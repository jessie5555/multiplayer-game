// server/index.ts
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";

// shared/config.ts
var CONFIG = {
  boardSize: 1e3,
  renderSize: 250,
  tickRate: 10,
  snapshotEvery: 3,
  winTerritoryPercent: 0.75,
  startingTerritoryWidth: 140,
  startingTroops: 5e4,
  neutralClaimCost: 0.18,
  diffusionRate: 0.05,
  directedFlowRate: 0.24,
  roadSpeedMultiplier: 3,
  kingProductionPerTick: 300,
  wallDefenseBonus: 1.5,
  wallDefenseRadius: 15,
  wallRadius: 4,
  pieceHealth: { pawn: 5e3, bishop: 1500, rook: 2e3, knight: 800, king: 4e3, queen: 2300 },
  pieceSpeed: { pawn: 0.2, bishop: 1, rook: 1, knight: 1.5, king: 0.3, queen: 1.1 },
  rookFireCooldownTicks: 50,
  rookRange: 120,
  rookDamage: 300,
  knightJumpDistance: 60,
  knightSpawnTroops: 500,
  knightLandingRadius: 5,
  queenRadius: 55,
  queenFlowBonus: 1.55,
  queenAttackBonus: 1.2,
  contactRadius: 4,
  contactDamage: 0.09,
  roomCapacity: 2,
  maxRooms: 2,
  reconnectGraceMs: 9e4
};

// shared/simulation.ts
var clamp = (v, a, b) => Math.max(a, Math.min(b, v));
var other = (p) => p === 1 ? 2 : 1;
var Simulation = class {
  n;
  length;
  owner;
  density;
  road;
  blocked;
  defense;
  commandAura;
  incoming1;
  incoming2;
  sent;
  pieces = [];
  targets = [null, null];
  tick = 0;
  winner = 0;
  stats = { territory: [0, 0], troops: [0, 0], pieces: [0, 0] };
  influenceDirty = true;
  nextId = 1;
  constructor(n = CONFIG.boardSize, setup = true) {
    this.n = n;
    this.length = n * n;
    this.owner = new Uint8Array(this.length);
    this.density = new Float32Array(this.length);
    this.road = new Uint8Array(this.length);
    this.blocked = new Uint8Array(this.length);
    this.defense = new Uint8Array(this.length);
    this.commandAura = new Uint8Array(this.length);
    this.incoming1 = new Float32Array(this.length);
    this.incoming2 = new Float32Array(this.length);
    this.sent = new Float32Array(this.length);
    if (setup) this.setup();
    this.refreshStats();
  }
  at(x, y) {
    return y * this.n + x;
  }
  setup() {
    const n = this.n, w = Math.max(1, Math.round(CONFIG.startingTerritoryWidth * n / CONFIG.boardSize)), d = CONFIG.startingTroops / (w * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < w; x++) {
      const a = this.at(x, y), b = this.at(n - 1 - x, y);
      this.owner[a] = 1;
      this.owner[b] = 2;
      this.density[a] = d;
      this.density[b] = d;
    }
    for (const p of [1, 2]) {
      const sx = (f) => p === 1 ? Math.floor(w * f) : n - 1 - Math.floor(w * f);
      const sy = (f) => clamp(Math.floor(n * f), 0, n - 1);
      for (let j = 0; j < 20; j++) this.addPiece(p, "pawn", sx(0.86), sy((j + 0.5) / 20));
      this.addPiece(p, "king", sx(0.18), sy(0.5));
      this.addPiece(p, "queen", sx(0.44), sy(0.5));
      for (const y of [0.25, 0.75]) {
        this.addPiece(p, "rook", sx(0.62), sy(y));
        this.addPiece(p, "bishop", sx(0.4), sy(y));
        this.addPiece(p, "knight", sx(0.62), sy(y === 0.25 ? 0.39 : 0.61));
      }
    }
    this.rebuildInfluence();
  }
  addPiece(owner, kind, x, y) {
    const hp = CONFIG.pieceHealth[kind];
    const p = { id: this.nextId++, owner, kind, x, y, hp, maxHp: hp, target: null, credit: 0, cooldown: 0 };
    this.pieces.push(p);
    this.influenceDirty = true;
    return p;
  }
  inBounds(x, y) {
    return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < this.n && y < this.n;
  }
  command(player, cmd) {
    if (this.winner || !cmd || !this.inBounds(cmd.x, cmd.y)) return false;
    if (cmd.type === "target") {
      this.targets[player - 1] = { x: cmd.x, y: cmd.y };
      return true;
    }
    if (cmd.type !== "move") return false;
    const p = this.pieces.find((x) => x.id === cmd.pieceId && x.owner === player);
    if (!p) return false;
    const dx = cmd.x - p.x, dy = cmd.y - p.y, ax = Math.abs(dx), ay = Math.abs(dy);
    if (!dx && !dy) {
      p.target = null;
      return true;
    }
    const line = dx === 0 || dy === 0, diag = ax === ay;
    let legal = false;
    switch (p.kind) {
      case "pawn":
        legal = line && (dy !== 0 || (player === 1 ? dx > 0 : dx < 0));
        break;
      case "bishop":
        legal = diag;
        break;
      case "rook":
        legal = line;
        break;
      case "king":
      case "queen":
        legal = line || diag;
        break;
      case "knight":
        legal = ax === CONFIG.knightJumpDistance && ay === CONFIG.knightJumpDistance / 2 || ay === CONFIG.knightJumpDistance && ax === CONFIG.knightJumpDistance / 2;
        break;
    }
    if (!legal) return false;
    if (p.kind === "knight" && this.blocked[this.at(cmd.x, cmd.y)] === other(player)) return false;
    p.target = { x: cmd.x, y: cmd.y };
    return true;
  }
  circle(x, y, r, fn) {
    for (let yy = Math.max(0, y - r); yy <= Math.min(this.n - 1, y + r); yy++) for (let xx = Math.max(0, x - r); xx <= Math.min(this.n - 1, x + r); xx++) if ((xx - x) ** 2 + (yy - y) ** 2 <= r * r) fn(this.at(xx, yy));
  }
  rebuildInfluence() {
    this.blocked.fill(0);
    this.defense.fill(0);
    this.commandAura.fill(0);
    for (const p of this.pieces) {
      if (p.kind === "pawn") {
        this.circle(p.x, p.y, CONFIG.wallRadius, (i) => this.blocked[i] = p.owner);
        this.circle(p.x, p.y, CONFIG.wallDefenseRadius, (i) => this.defense[i] |= p.owner);
      }
      if (p.kind === "queen") this.circle(p.x, p.y, CONFIG.queenRadius, (i) => this.commandAura[i] |= p.owner);
    }
    this.influenceDirty = false;
  }
  landKnight(p) {
    const cells = [];
    this.circle(p.x, p.y, CONFIG.knightLandingRadius, (i) => {
      if (this.blocked[i] !== other(p.owner)) cells.push(i);
    });
    const portion = CONFIG.knightSpawnTroops / Math.max(1, cells.length);
    for (const i of cells) {
      if (this.owner[i] === p.owner) {
        this.density[i] += portion;
        continue;
      }
      const def = this.density[i];
      if (portion > def + (this.owner[i] === 0 ? CONFIG.neutralClaimCost : 0)) {
        this.owner[i] = p.owner;
        this.density[i] = portion - def - CONFIG.neutralClaimCost;
      } else this.density[i] = Math.max(0, def - portion);
    }
  }
  movePieces() {
    for (const p of this.pieces) {
      if (!p.target) {
        p.credit = 0;
        continue;
      }
      p.credit += CONFIG.pieceSpeed[p.kind];
      if (p.kind === "knight") {
        if (p.credit < CONFIG.knightJumpDistance / 2) continue;
        const { x, y } = p.target;
        if (this.blocked[this.at(x, y)] === other(p.owner) || this.pieces.some((q) => q.id !== p.id && q.x === x && q.y === y)) {
          p.target = null;
          p.credit = 0;
          continue;
        }
        p.x = x;
        p.y = y;
        p.target = null;
        p.credit = 0;
        this.landKnight(p);
        continue;
      }
      while (p.credit >= 1 && p.target) {
        const dx = Math.sign(p.target.x - p.x), dy = Math.sign(p.target.y - p.y), x = p.x + dx, y = p.y + dy;
        if (!this.inBounds(x, y) || this.blocked[this.at(x, y)] === other(p.owner) || this.pieces.some((q) => q.id !== p.id && q.x === x && q.y === y)) {
          p.target = null;
          p.credit = 0;
          break;
        }
        if (p.kind === "bishop") this.road[this.at(p.x, p.y)] = 1;
        p.x = x;
        p.y = y;
        p.credit--;
        if (p.kind === "bishop") this.road[this.at(x, y)] = 1;
        if (p.kind === "pawn" || p.kind === "queen") this.influenceDirty = true;
        if (x === p.target.x && y === p.target.y) {
          p.target = null;
          p.credit = 0;
        }
      }
    }
    if (this.influenceDirty) this.rebuildInfluence();
  }
  produce() {
    for (const p of this.pieces) if (p.kind === "king") {
      const cells = [];
      this.circle(p.x, p.y, 5, (i) => {
        if (this.owner[i] === p.owner || this.owner[i] === 0 && this.blocked[i] !== other(p.owner)) cells.push(i);
      });
      const portion = CONFIG.kingProductionPerTick / Math.max(cells.length, 1);
      for (const i of cells) {
        if (this.owner[i] === 0) {
          if (portion <= CONFIG.neutralClaimCost) continue;
          this.owner[i] = p.owner;
          this.density[i] += portion - CONFIG.neutralClaimCost;
        } else this.density[i] += portion;
      }
    }
  }
  flow() {
    const n = this.n, own = this.owner, den = this.density, blocked = this.blocked, road = this.road, a = this.incoming1, b = this.incoming2, sent = this.sent, aura = this.commandAura;
    a.fill(0);
    b.fill(0);
    sent.fill(0);
    for (let y = 0, i = 0; y < n; y++) for (let x = 0; x < n; x++, i++) {
      const p = own[i], d = den[i];
      if (!p || d < 1e-4) continue;
      const inc = p === 1 ? a : b, enemy = other(p), target = this.targets[p - 1], boost = (road[i] ? CONFIG.roadSpeedMultiplier : 1) * (aura[i] & p ? CONFIG.queenFlowBonus : 1);
      let spent = 0;
      const dx = target ? target.x - x : 0, dy = target ? target.y - y : 0;
      for (let dir = 0; dir < 4; dir++) {
        let j = -1, toward = false;
        if (dir === 0 && x > 0) {
          j = i - 1;
          toward = dx < 0;
        }
        if (dir === 1 && x < n - 1) {
          j = i + 1;
          toward = dx > 0;
        }
        if (dir === 2 && y > 0) {
          j = i - n;
          toward = dy < 0;
        }
        if (dir === 3 && y < n - 1) {
          j = i + n;
          toward = dy > 0;
        }
        if (j < 0 || blocked[j] === enemy) continue;
        let amount = own[j] === p ? Math.max(0, d - den[j]) * CONFIG.diffusionRate : d * CONFIG.diffusionRate;
        if (toward) {
          const axes = (dx !== 0 ? 1 : 0) + (dy !== 0 ? 1 : 0);
          amount += d * CONFIG.directedFlowRate * boost / axes;
        }
        amount = Math.min(amount, d * 0.85 - spent);
        if (amount <= 0 || own[j] === 0 && amount <= CONFIG.neutralClaimCost) continue;
        inc[j] += amount;
        spent += amount;
      }
      sent[i] = spent;
    }
    for (let i = 0; i < this.length; i++) {
      const p = own[i], remaining = Math.max(0, den[i] - sent[i]), f1 = a[i] + (p === 1 ? remaining : 0), f2 = b[i] + (p === 2 ? remaining : 0);
      if (!f1 && !f2) {
        den[i] = 0;
        continue;
      }
      if (!f1 || !f2) {
        const winner = f1 ? 1 : 2, v = f1 || f2;
        if (p === winner) {
          den[i] = v;
          continue;
        }
        if (p === 0 && v <= CONFIG.neutralClaimCost) {
          den[i] = 0;
          continue;
        }
        if (p === 0) den[i] = v - CONFIG.neutralClaimCost;
        else den[i] = v;
        own[i] = winner;
        continue;
      }
      const v1 = f1 * (p === 1 && this.defense[i] & 1 ? CONFIG.wallDefenseBonus : 1) * (aura[i] & 1 ? CONFIG.queenAttackBonus : 1), v2 = f2 * (p === 2 && this.defense[i] & 2 ? CONFIG.wallDefenseBonus : 1) * (aura[i] & 2 ? CONFIG.queenAttackBonus : 1);
      if (v1 > v2) {
        const left = f1 * (1 - v2 / v1);
        if (p === 0 && left <= CONFIG.neutralClaimCost) {
          den[i] = 0;
          continue;
        }
        own[i] = 1;
        den[i] = Math.max(0, left - (p === 0 ? CONFIG.neutralClaimCost : 0));
      } else if (v2 > v1) {
        const left = f2 * (1 - v1 / v2);
        if (p === 0 && left <= CONFIG.neutralClaimCost) {
          den[i] = 0;
          continue;
        }
        own[i] = 2;
        den[i] = Math.max(0, left - (p === 0 ? CONFIG.neutralClaimCost : 0));
      } else den[i] = 0;
    }
  }
  artillery() {
    for (const p of this.pieces) if (p.kind === "rook") {
      if (p.cooldown > 0) {
        p.cooldown--;
        continue;
      }
      p.cooldown = CONFIG.rookFireCooldownTicks - 1;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let budget = CONFIG.rookDamage;
        for (let step = 1; step <= CONFIG.rookRange && budget > 0; step++) {
          const x = p.x + dx * step, y = p.y + dy * step;
          if (!this.inBounds(x, y)) break;
          const i = this.at(x, y);
          if (this.owner[i] === other(p.owner) && this.density[i] > 0) {
            const lost = Math.min(budget, this.density[i]);
            this.density[i] -= lost;
            budget -= lost;
          }
          for (const q of this.pieces) if (q.owner !== p.owner && Math.abs(q.x - x) <= 1 && Math.abs(q.y - y) <= 1 && budget > 0) {
            const hit = Math.min(budget, 100);
            q.hp -= hit * 0.35;
            budget -= hit;
          }
          if (this.blocked[i] === other(p.owner)) break;
        }
      }
    }
  }
  contact() {
    for (const p of this.pieces) {
      let enemy = 0;
      this.circle(p.x, p.y, CONFIG.contactRadius, (i) => {
        if (this.owner[i] === other(p.owner)) enemy += this.density[i];
      });
      p.hp -= enemy * CONFIG.contactDamage;
    }
    const old = this.pieces.length;
    this.pieces = this.pieces.filter((p) => p.hp > 0);
    if (old !== this.pieces.length) this.rebuildInfluence();
  }
  refreshStats() {
    let t1 = 0, t2 = 0, d1 = 0, d2 = 0;
    for (let i = 0; i < this.length; i++) {
      if (this.owner[i] === 1) {
        t1++;
        d1 += this.density[i];
      } else if (this.owner[i] === 2) {
        t2++;
        d2 += this.density[i];
      }
    }
    this.stats = { territory: [t1, t2], troops: [Math.round(d1), Math.round(d2)], pieces: [this.pieces.filter((p) => p.owner === 1).length, this.pieces.filter((p) => p.owner === 2).length] };
  }
  step() {
    if (this.winner) return;
    this.tick++;
    this.movePieces();
    this.produce();
    this.flow();
    this.artillery();
    this.contact();
    this.refreshStats();
    if (this.stats.territory[0] >= this.length * CONFIG.winTerritoryPercent || this.stats.troops[1] === 0 && this.stats.pieces[1] === 0) this.winner = 1;
    else if (this.stats.territory[1] >= this.length * CONFIG.winTerritoryPercent || this.stats.troops[0] === 0 && this.stats.pieces[0] === 0) this.winner = 2;
  }
  renderMap(size = CONFIG.renderSize) {
    const out = new Uint8Array(size * size * 3), scale = this.n / size;
    for (let y = 0, k = 0; y < size; y++) for (let x = 0; x < size; x++, k += 3) {
      let a = 0, b = 0, d1 = 0, d2 = 0, r = 0;
      const y0 = Math.floor(y * scale), y1 = Math.floor((y + 1) * scale), x0 = Math.floor(x * scale), x1 = Math.floor((x + 1) * scale);
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
        const i = this.at(xx, yy);
        if (this.owner[i] === 1) {
          a++;
          d1 += this.density[i];
        } else if (this.owner[i] === 2) {
          b++;
          d2 += this.density[i];
        }
        r |= this.road[i];
      }
      const area = Math.max(1, (y1 - y0) * (x1 - x0));
      out[k] = (a || b ? a >= b ? 1 : 2 : 0) | (r ? 4 : 0);
      out[k + 1] = clamp(Math.round(Math.log1p(d1 / area) * 65), 0, 255);
      out[k + 2] = clamp(Math.round(Math.log1p(d2 / area) * 65), 0, 255);
    }
    return out;
  }
};

// shared/wire.ts
function encodeMap(map, previous, tick) {
  const count2 = map.length / 3;
  let changes = 0;
  if (previous) for (let i = 0; i < count2; i++) {
    const j = i * 3;
    if (map[j] !== previous[j] || map[j + 1] !== previous[j + 1] || map[j + 2] !== previous[j + 2]) changes++;
  }
  const full = !previous || changes * 5 >= map.length || changes > 65535;
  const data = new Uint8Array(full ? 5 + map.length : 7 + changes * 5), v = new DataView(data.buffer);
  data[0] = full ? 1 : 2;
  v.setUint32(1, tick, true);
  if (full) data.set(map, 5);
  else {
    v.setUint16(5, changes, true);
    let w = 7;
    for (let i = 0; i < count2; i++) {
      const j = i * 3;
      if (map[j] !== previous[j] || map[j + 1] !== previous[j + 1] || map[j + 2] !== previous[j + 2]) {
        v.setUint16(w, i, true);
        data.set(map.subarray(j, j + 3), w + 2);
        w += 5;
      }
    }
  }
  return data;
}

// server/index.ts
var rooms = /* @__PURE__ */ new Map();
var sessions = /* @__PURE__ */ new Map();
var secret = () => randomBytes(24).toString("hex");
var slot = () => ({ token: secret(), socket: null, lastSeen: Date.now(), lastCommand: 0, previous: null });
var json = (ws, msg) => {
  if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 2e6) ws.send(JSON.stringify(msg));
};
var count = (r) => r.slots.filter((s) => s?.socket?.readyState === WebSocket.OPEN).length;
var lobby = (r) => {
  for (const s of r.slots) if (s?.socket) json(s.socket, { type: "lobby", players: count(r), started: r.begun, practice: r.bot, paused: r.begun && !active(r), code: r.code });
};
var active = (r) => r.bot ? count(r) === 1 : count(r) === 2;
var sendState = (r, force = false) => {
  const sim = r.sim, map = sim.renderMap();
  for (const s of r.slots) {
    if (!s?.socket || s.socket.readyState !== WebSocket.OPEN || s.socket.bufferedAmount > 1e6) continue;
    const packet = encodeMap(map, force ? null : s.previous, sim.tick);
    s.socket.send(packet, { binary: true });
    s.previous = map;
    json(s.socket, { type: "state", tick: sim.tick, stats: sim.stats, pieces: sim.pieces, targets: sim.targets, winner: sim.winner, paused: !active(r) });
  }
};
var server = createServer(async (req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }
  if (req.url === "/" || req.url === "/index.html") {
    try {
      const body = await readFile(new URL("./index.html", import.meta.url));
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
      res.end(body);
    } catch {
      res.writeHead(503);
      res.end("Client not built");
    }
    return;
  }
  res.writeHead(404);
  res.end("Not found");
});
var wsServer = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
server.on("upgrade", (req, socket, head) => {
  const origin = req.headers.origin;
  const port = process.env.PORT || "10000";
  if (req.url !== "/ws" || origin && !/^https:\/\/jessie5555\.github\.io$/.test(origin) && !/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    socket.destroy();
    return;
  }
  wsServer.handleUpgrade(req, socket, head, (ws) => wsServer.emit("connection", ws, req));
});
function attach(ws, r, p, s) {
  if (s.socket && s.socket !== ws) {
    sessions.delete(s.socket);
    s.socket.close(4001, "Reconnected from another tab");
  }
  s.socket = ws;
  s.previous = null;
  s.lastSeen = Date.now();
  sessions.set(ws, { room: r, player: p });
  if (!r.begun && (r.bot || count(r) === 2)) r.begun = true;
  json(ws, { type: "welcome", code: r.code, player: p, token: s.token, boardSize: CONFIG.boardSize, renderSize: CONFIG.renderSize, tickRate: CONFIG.tickRate, practice: r.bot });
  lobby(r);
  sendState(r, true);
}
function error(ws, message) {
  json(ws, { type: "error", message });
}
wsServer.on("connection", (ws) => {
  if (wsServer.clients.size > 20) {
    ws.close(1013, "Server busy");
    return;
  }
  let alive = true;
  const timer = setTimeout(() => {
    if (!sessions.has(ws)) ws.close(4e3, "No room joined");
  }, 2e4);
  ws.on("pong", () => alive = true);
  const heartbeat = setInterval(() => {
    if (!alive) {
      ws.terminate();
      return;
    }
    alive = false;
    ws.ping();
  }, 15e3);
  ws.on("message", (raw, isBinary) => {
    if (isBinary) return;
    let m;
    try {
      m = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!m || typeof m !== "object") return;
    const current = sessions.get(ws);
    if (m.type === "ping") {
      json(ws, { type: "pong", at: m.at });
      return;
    }
    if (!current) {
      if (m.type === "create" || m.type === "practice") {
        if (rooms.size >= CONFIG.maxRooms) {
          error(ws, "Server at capacity. Try again after a lobby closes.");
          return;
        }
        let code;
        do {
          code = randomBytes(4).toString("hex").toUpperCase();
        } while (rooms.has(code));
        const r2 = { code, slots: [slot(), null], sim: new Simulation(), created: Date.now(), begun: false, bot: m.type === "practice", expired: false };
        rooms.set(code, r2);
        attach(ws, r2, 1, r2.slots[0]);
        return;
      }
      if (m.type === "join" && typeof m.code === "string") {
        const r2 = rooms.get(m.code.trim().toUpperCase());
        if (!r2 || r2.bot || r2.expired) {
          error(ws, "Room not found. Ask for a new code.");
          return;
        }
        if (r2.slots[1]) {
          error(ws, "Room is full. Use your original browser to reconnect.");
          return;
        }
        r2.slots[1] = slot();
        attach(ws, r2, 2, r2.slots[1]);
        return;
      }
      if (m.type === "resume" && typeof m.code === "string" && typeof m.token === "string") {
        const r2 = rooms.get(m.code);
        if (!r2 || r2.expired) {
          error(ws, "Room expired. Start a new match.");
          return;
        }
        const idx = r2.slots.findIndex((s2) => s2?.token === m.token);
        if (idx < 0) {
          error(ws, "Reconnect token expired.");
          return;
        }
        attach(ws, r2, idx + 1, r2.slots[idx]);
        return;
      }
      return;
    }
    const { room: r, player: p } = current, s = r.slots[p - 1];
    s.lastSeen = Date.now();
    if (m.type === "leave") {
      r.expired = true;
      for (const q of r.slots) if (q?.socket) {
        json(q.socket, { type: "ended", message: "A player left the match." });
        q.socket.close(4002, "Match ended");
      }
      rooms.delete(r.code);
      return;
    }
    if (m.type === "resync") {
      s.previous = null;
      sendState(r, true);
      return;
    }
    if (!active(r) || !r.begun || r.sim.winner) return;
    if (Date.now() - s.lastCommand < 55) return;
    if (m.type === "target" || m.type === "move") {
      s.lastCommand = Date.now();
      if (!r.sim.command(p, m)) error(ws, "Illegal move. Check the Titan movement pattern.");
    }
  });
  ws.on("close", () => {
    clearInterval(heartbeat);
    clearTimeout(timer);
    const s = sessions.get(ws);
    sessions.delete(ws);
    if (s) {
      const slot2 = s.room.slots[s.player - 1];
      if (slot2.socket === ws) {
        slot2.socket = null;
        slot2.lastSeen = Date.now();
        lobby(s.room);
      }
    }
  });
  ws.on("error", () => {
  });
});
function bot(r) {
  const sim = r.sim;
  if (sim.tick % 30 === 0) {
    const king = sim.pieces.find((p) => p.owner === 1 && p.kind === "king");
    const y = king ? king.y : 500;
    sim.command(2, { type: "target", x: Math.max(0, 350 + Math.round(Math.sin(sim.tick / 100) * 140)), y: Math.max(0, Math.min(999, y + Math.round(Math.cos(sim.tick / 80) * 140))) });
  }
  if (sim.tick % 160 === 0) {
    const knight = sim.pieces.find((p) => p.owner === 2 && p.kind === "knight" && !p.target);
    if (knight) {
      const dx = -CONFIG.knightJumpDistance, dy = knight.y < 500 ? 30 : -30;
      sim.command(2, { type: "move", pieceId: knight.id, x: knight.x + dx, y: knight.y + dy });
    }
  }
}
var last = performance.now();
var overruns = 0;
setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    if (r.expired || r.slots.some((s) => s && !s.socket && now - s.lastSeen > CONFIG.reconnectGraceMs) || !r.begun && now - r.created > 3e5) {
      for (const s of r.slots) if (s?.socket) {
        json(s.socket, { type: "ended", message: "Room expired after disconnect." });
        s.socket.close(4002);
      }
      rooms.delete(code);
      continue;
    }
    if (!r.begun || !active(r) || r.sim.winner) continue;
    const start = performance.now();
    if (r.bot) bot(r);
    r.sim.step();
    if (r.sim.tick % CONFIG.snapshotEvery === 0 || r.sim.winner) sendState(r);
    if (performance.now() - start > 100) overruns++;
  }
  if (performance.now() - last > 6e4) {
    if (overruns) console.log("Tick budget overruns in last minute:", overruns);
    last = performance.now();
    overruns = 0;
  }
}, 1e3 / CONFIG.tickRate);
server.listen(Number(process.env.PORT || 1e4), "0.0.0.0", () => console.log("Strategy server listening on", process.env.PORT || 1e4));
