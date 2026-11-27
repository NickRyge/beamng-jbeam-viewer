# Getting started

## Requirements
- Node 20+ and npm
- VS Code 1.90+
- A BeamNG.drive install (the viewer reads `content/vehicles/*.zip` directly; nothing is extracted)

## Build and run
```sh
npm install
npm run build        # bundles dist/extension.js (Node) + dist/webview.js (browser)
npm run watch        # rebuild on change
npm run typecheck
```
In VS Code, press **F5** ("Run Extension") to start a dev host.
- To view a mod alongside the game, open the mod folder (the one containing `vehicles/`) in the dev host.
- Open the Command Palette and run:
  - **BeamNG Viewer: Pick Vehicle** to choose a model, then a `.pc`. A viewer panel opens.
  - **BeamNG Viewer: Show Loaded Sources** to list every mounted layer and its priority in the "BeamNG Viewer" output channel.

## Settings
| Setting | Default | Meaning |
|---|---|---|
| `beamngViewer.gamePath` | `""` | Game install folder. When empty, the viewer tries common Steam paths (including `D:/Steam/...`). |
| `beamngViewer.extraMods` | `[]` | Extra mod folders or `.zip` files, layered above the game and below the workspace. Earlier entries win. |

Layer priority: workspace folder(s) that contain `vehicles/` (100) > `extraMods` (50) > game zips (0).

## Tests
```sh
npm test                       # unit tests (no game needed)
```
Integration tests run only when these env vars are set (PowerShell):
```powershell
$env:BEAMNG_GAME_PATH = "D:\Steam\steamapps\common\BeamNG.drive"
$env:BEAMNG_MOD_PATH  = "$env:LOCALAPPDATA\BeamNG\BeamNG.drive\current\mods\unpacked\danish_police_live"  # optional
npm test
```
Never commit game assets (`.dds`, `.dae` and `.cdae` are gitignored).
