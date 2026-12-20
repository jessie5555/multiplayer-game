# Multiplayer Game Starter
A two-player browser game foundation hosted on GitHub Pages. No backend account, build tooling, or API keys.

## Play
Open the GitHub Pages site on two devices. One player clicks Create room and shares the invite link or code. The other joins. Move your token with arrow keys, WASD, or the on-screen controls. Both players see the shared state; reset is host-only. Ping measures a data-channel round trip.

## Architecture
- index.html / styles.css: responsive lobby and test arena.
- network.js: reusable PeerJS transport, room IDs, connection lifecycle, send/receive.
- game.js: pure state model and host-side move validation.
- app.js: lobby and rendering, host-authoritative state, guest inputs.
- test.cjs: Node unit tests (node --test test.cjs).
PeerJS 1.5.5 is loaded from jsDelivr; it uses the public signaling service. No TURN credentials are embedded. Some networks may require a relay. Room codes are random bearer invitations, not authenticated accounts; share privately. The host must stay connected; state is ephemeral and the host can modify it. This is not anti-cheat or persistent matchmaking.

To extend: replace the state reducer and renderer; send guest inputs through Room.send(), and publish validated snapshots from the host. Add persistence or a dedicated authoritative server only when needed.
