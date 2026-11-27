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

Layer priority: workspace folder(s) that contain `vehicles/` (100) > `extraMods` (50) > game zips (0).

## Tests
```sh
npm test                       # unit tests (no game needed)
```
Tests run with `--throw-deprecation`, so any deprecated Node API use fails the suite.

Integration tests run only when these env vars are set (PowerShell):
```powershell
$env:BEAMNG_GAME_PATH = "D:\Steam\steamapps\common\BeamNG.drive"
$env:BEAMNG_MOD_PATH  = "$env:LOCALAPPDATA\BeamNG\BeamNG.drive\current\mods\unpacked\danish_police_live"  # optional
npm test
```
Never commit game assets (`.dds`, `.dae` and `.cdae` are gitignored).

## Troubleshooting
- **No "BeamNG Viewer" icon:** you are looking at the original window, not the **[Extension Development Host]** window. Or the build failed: check the Terminal panel in the original window.
- **Deprecation warnings (e.g. DEP0005) in the debug console:** the test window disables other extensions so they can't cause it. If one still shows, run `npm test`. If tests pass, the warning comes from VS Code itself, not this extension.
