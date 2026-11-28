# Agent notes

- Read `docs/README.md`, then `docs/status.md`, before doing anything. New to BeamNG? Read `docs/beamng-handbook.md`.
- Develop iteratively: one small, runnable, committed step at a time, and report to the user after each one.
- **Keep the docs current in the same commit** (rules in `docs/README.md`).
- The host does all BeamNG logic; the webview only renders. Rendering is unlit and textures are mandatory; the one exception is the opt-in **Lit (preview)** layer (user-approved 2026-11-29, for judging metallic/roughness/clear coat).
- Load forward (top-down) like the game: index part → file once, then walk the slot tree from the root. Never search backward.
- Prefer `.cdae` meshes over `.dae`.
- The game's Lua in `<game>/lua/common/jbeam/` is the source of truth for loader behaviour.
- Never commit game assets.
- Before committing: `npm run typecheck && npm run build && npm test`. Set `BEAMNG_GAME_PATH` / `BEAMNG_MOD_PATH` so the real-data and e2e tests run. For UI/extension changes, also run `npm run test:vscode`, which runs inside a real VS Code.
- Every new webview message type or UI path gets covered in `test/e2e/webview.fixture.test.ts`.
- If the user reports a crash, check VS Code's logs first (`%APPDATA%/Code/logs/<latest>/main.log`, `window*/exthost/`), then reproduce with the e2e or VS Code tests before guessing.
