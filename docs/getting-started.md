# Getting started

## Requirements
- Node 20+ and npm
- VS Code 1.90+
- A BeamNG.drive install (the viewer reads `content/vehicles/*.zip` directly; nothing is extracted)

## Build
```sh
npm install
npm run build        # bundles dist/extension.js (Node) + dist/webview.js (browser)
npm run watch        # rebuild on change
npm run typecheck
```

## Try it (step by step)
The extension is not installed into your normal VS Code. It runs in a separate **test window** ("Extension Development Host").

1. In VS Code, **File → Open Folder** and open this repo (`beamng-jbeam-viewer`). It has to be the opened folder, not a file from it.
2. Press **F5**, or open the Run and Debug view and start **Run Extension**. The build runs first, then a second VS Code window opens. Its title bar says **[Extension Development Host]**.
3. That window opens the `danish_police_live` mod as its workspace (set in `.vscode/launch.json`) and runs with all other extensions turned off.
4. In the **test window**, click the car icon **"BeamNG Viewer"** in the Activity Bar (the far-left icon strip).
5. The **Vehicles** list loads. Vehicles your mod touches are starred and listed first. Expand one and click a `.pc` (or "(slot defaults)").
6. A viewer tab opens. In M0 it shows a spinning test cube and a summary in the top-left: model, config and sources. It does not render the car yet.

Other ways in:
- Open any `.pc` file and click the **▶ Render in BeamNG Viewer** button at the top-right of the editor, or right-click a `.pc` in the Explorer.
- Command Palette (`Ctrl+Shift+P`), type "BeamNG Viewer". Commands: Pick Vehicle, Reload Sources, Show Loaded Sources.
- Logs: **View → Output**, then pick "BeamNG Viewer" in the dropdown.

To use a different mod, edit the last entry of `args` in `.vscode/launch.json`, or open another folder in the test window.

## Settings
| Setting | Default | Meaning |
|---|---|---|
| `beamngViewer.gamePath` | `""` | Game install folder. When empty, the viewer tries common Steam paths (including `D:/Steam/...`). |
| `beamngViewer.userFolder` | `""` | BeamNG user folder. When empty, uses `%LOCALAPPDATA%/BeamNG/BeamNG.drive/current`. Its `temp/vehicles` holds the game's compiled `.cdae` of mod meshes. |
| `beamngViewer.extraMods` | `[]` | Extra mod folders or `.zip` files, layered above the game and below the workspace. Earlier entries win. |
| `beamngViewer.agent.enabled` | `true` | Run the agent (MCP) server on 127.0.0.1 (token required) so an agent such as Claude Code can work in the open skin editor. See [agent-mcp.md](agent-mcp.md). |
| `beamngViewer.agent.port` | `47815` | Its port. The command **BeamNG Viewer: Set Up Agent Access (MCP)** copies the `claude mcp add` line. |
| `beamngViewer.vehicleTypes` | `["Car","Truck","Heavy Machinery"]` | `info.json` "Type" values listed in the Vehicles view and Pick Vehicle (others: Prop, Trailer, Traffic, Debug). Vehicles your workspace mod touches are always listed. |

Layer priority: workspace folder(s) that contain `vehicles/` (100) > `extraMods` (50) > game zips (0).

## Tests
There are four layers, from fastest to most real:

| Layer | Command | Needs | Catches |
|---|---|---|---|
| Unit | `npm test` | nothing | parser, resolver, expressions, DDS, VFS logic |
| Webview e2e (fixture) | `npm test` | Chrome or Edge installed | **any crash in the webview code**: the real `dist/webview.js` + real page HTML in headless Chrome, fed every message type; toolbar, tree, tabs, picking, orbit |
| Integration (real data) | `npm test` + env vars below | game install (+ mod) | the whole host pipeline on real vehicles; webview e2e with real meshes and textures (screenshots in `test-output/`) |
| VS Code | `npm run test:vscode` | network once (downloads VS Code into `.vscode-test/`) | **extension host crashes**, activation, sidebar, background indexing, opening real vehicles inside actual VS Code, webview errors |

- Tests run with `--throw-deprecation`, so any deprecated Node API use fails the suite.
- `*.probe.test.ts` files are investigations that derived conventions from game data (prop rotation, light direction, material flags). They are slow and skipped by default; run them with `BEAMNG_PROBES=1`. Their conclusions are locked in by regular unit tests.
- `npm run test:vscode` opens a VS Code window for ~30 s with a throwaway profile and other extensions disabled. `VSCODE_PATH` tests a specific `Code.exe` instead of the downloaded one.
- The webview reports its own errors: uncaught exceptions and rejected promises go to the "BeamNG Viewer" output channel and show in red in the viewer HUD.
- Run `npm run test:vscode` before telling the user a UI change works.
- `npm run test:vscode` also runs the **skin editor performance probe** in the real window: idle, dragging a small and a large shape, and the background slider, each for 2 s. Its step line (`skin probe (...)`) gives the median / p90 frame time and the time per frame part (raster, car, flat, overlay, changed). Headless Chrome can't measure this (it never presents frames).

Integration tests run only when these env vars are set (PowerShell):
```powershell
$env:BEAMNG_GAME_PATH = "D:\Steam\steamapps\common\BeamNG.drive"
$env:BEAMNG_MOD_PATH  = "$env:LOCALAPPDATA\BeamNG\BeamNG.drive\current\mods\unpacked\danish_police_live"  # optional
npm test
```
Never commit game assets (`.dds`, `.dae` and `.cdae` are gitignored).

## Troubleshooting
- **The test window closes/crashes right away (extension host "crashed with code 134"):** check whether VS Code is mid-update (`main.log` says "Code is currently being updated", or an update is pending). Close **all** VS Code windows so the update can finish, restart, then press F5. Confirm the extension itself is fine with `npm run test:vscode`, which runs on a clean VS Code.
- **No "BeamNG Viewer" icon:** you are looking at the original window, not the **[Extension Development Host]** window. Or the build failed: check the Terminal panel in the original window.
- **Deprecation warnings (e.g. DEP0005) in the debug console:** the test window disables other extensions so they can't cause it. If one still shows, run `npm test`. If tests pass, the warning comes from VS Code itself, not this extension.
