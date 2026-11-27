# Agent notes

- Read `docs/README.md`, then `docs/status.md`, before doing anything.
- Develop iteratively: one small, runnable, committed step at a time, and report to the user after each one.
- **Keep the docs current in the same commit** (rules in `docs/README.md`).
- The host does all BeamNG logic; the webview only renders. Rendering is unlit and textures are mandatory.
- Load forward (top-down) like the game: index part → file once, then walk the slot tree from the root. Never search backward.
- Prefer `.cdae` meshes over `.dae`.
- The game's Lua in `<game>/lua/common/jbeam/` is the source of truth for loader behaviour.
- Never commit game assets.
- Before committing: `npm run typecheck && npm run build && npm test`.
