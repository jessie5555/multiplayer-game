# Titanfall Chess — working title
Original 2-player real-time territory strategy prototype. GitHub Pages hosts the prebuilt browser client; Node/`ws` runs an authoritative 1000×1000 simulation at 10 ticks/sec. No PeerJS or TURN required.

## Play
Create a match, share the 8-character code or invite link, and wait for your friend. You can also practice against a basic bot. Choose Move, Attack, or Defend, adjust the radius, tap a friendly troop concentration, then tap the destination or Titan. Multiple local orders can run concurrently. Move orders push a broad wave; Attack and Defend focus and follow Titans. Choose Titans mode or use the roster to move or target enemy pieces. Drag to pan, scroll/pinch or use +/- to zoom; click the minimap to center. Use heatmap buttons. Select the same piece type in roster repeatedly to cycle living units. Victory requires 75% owned tiles or zero enemy troops and Titans.

## Development
`npm ci`, `npm run check`, `npm run build`, `npm test`, `npm start`; visit http://localhost:10000. With server running, `node tests/online.mjs` verifies two clients and reconnect. Build generates root `index.html` for GitHub Pages and `server.mjs` for Render. Commit the source archive and build outputs together. The published source.zip contains the editable project. Deploy server with Node runtime, `npm ci --include=dev && npm run build`, `npm start`, `/healthz` health check; configure client endpoint in server settings if needed.

## Structure
- client/: responsive Canvas renderer, lobby and input, minimap, heat views
- shared/: typed-array authoritative simulation, balance config, binary delta codec
- server/: room lifecycle and WebSocket command handling, 90s reconnect
- tests/: simulation, wire format, load and online integration tests

## Balance decisions / limitations
Fixed formation, Queen is provisional commander with local 1.55× flow and 1.2× attack auras; roads help current owner; walls only boost defense; no fog. V2 tuning: three kings per player, 300 troops per king per tick; claim cost .012; walls block both armies and all ground Titans, and can be destroyed by focused sieges. Roads permit up to 7× commanded base stride, troop density increases Titan movement speed up to 2×. Local steering uses greedy obstacle avoidance; complicated wall layouts may require intermediate destinations. These values require playtesting. Knight jumps 60×30 and creates a 5-tile-radius pocket. King moves along lines in single-tile steps. The host is not privileged: all commands are validated on the server. No shop, Titan rebuilding, persistence, public matchmaking, or anti-abuse beyond small room/command limits. Matches in RAM end on server restart. Free server performance and long-match balance require real playtesting. Client render map is downsampled to 250×250; tiles are simulated at full resolution. Complete grid scanned each tick (measured locally); further chunk activation is an optimization milestone.
