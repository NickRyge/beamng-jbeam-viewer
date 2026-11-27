# Code map

There are two runtimes. The **extension host** (Node) does all the I/O and BeamNG logic. The **webview** (browser, three.js) only renders. They talk through `src/protocol/messages.ts`.

```
src/
  extension.ts              Commands, lazy mounting of sources, opening panels
  vfs/                      Layered virtual filesystem (like the game's)
    vpath.ts                VPath normalisation ("/vehicles/..."), case-insensitive keys
    types.ts                IFileSource interface
    LooseDirSource.ts       Unpacked folder (mods, the workspace)
    ZipSource.ts            Zip archive; reads only the central dir, inflates entries on demand
    VirtualFS.ts            Priority layering: resolve / resolveAll / list / read
    mountSources.ts         Finds the game path; mounts workspace > extraMods > game zips
  catalog/
    VehicleCatalog.ts       Models + .pc files from file listings only (no reads)
    VehiclesTree.ts         Sidebar "Vehicles" tree (mod vehicles first); click a config to open the viewer
  protocol/
    messages.ts             Typed host <-> webview messages (PROTOCOL_VERSION)
  viewer/
    ViewerPanel.ts          Webview panel: HTML/CSP, message queue until 'ready'
  webview/
    main.ts                 three.js scene; Z-up vehicleRoot; unlit materials only
test/
  vfs.test.ts               Unit tests (vpath, layering, catalog)
  helpers/MemorySource.ts   In-memory IFileSource for tests
  integration/game.test.ts  Real install + mod (env-gated)
media/icon.svg              Activity Bar icon
esbuild.mjs                 Builds dist/extension.js and dist/webview.js
vitest.config.mts           Tests run with --throw-deprecation
.vscode/launch.json         F5: test window with other extensions disabled, opens the police mod
```

Modules planned but not written yet: `jbeam/parse`, `jbeam/index`, `config`, `jbeam/resolve`, `jbeam/assemble`, `mesh`, `material`, `scene`. See DESIGN.md §3.1.
