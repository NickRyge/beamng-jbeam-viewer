# Status

_Last updated: 2026-11-27_

## Milestones
| | Milestone | State |
|---|---|---|
| M0 | Skeleton: extension, build, webview test cube, settings, VFS + vehicle picker | ✅ done |
| M1 | Lax JSON parser with source maps, part index + disk cache | ⏭ next |
| M2 | .pc → slot tree → nodes/beams wireframe, click-to-source | |
| M3 | Flexbodies (cdae) + textures (DDS incl. BC7) | |
| M4 | Props, light gizmos, per-PBR-layer views | |
| M5 | Paints, DAE fallback, live reload, diagnostics | |

## What works now (M0)
- An Activity Bar icon **BeamNG Viewer** opens a **Vehicles** tree. Vehicles the mod touches are starred and listed first, each with its configs underneath. Clicking a config opens a viewer panel. The panel shows a spinning test cube and the vehicle summary; it does not render the vehicle yet.
- A **▶ Render** button sits on any open `.pc` file. Right-clicking a `.pc` in the Explorer does the same.
- Commands: Pick Vehicle (quick pick), Reload Sources, Show Loaded Sources.
- Pressing F5 opens a test window with other extensions disabled and `danish_police_live` as the workspace.
- Tests fail on any Node deprecation (`--throw-deprecation`). The DEP0005 the user saw did not come from our code: yauzl only falls back to `new Buffer` on Node < 4.5, and verified runs are clean.
- Mounting all 126 game zips (central directories only) takes about 0.4 s. The catalog finds 125 models (it includes non-car "vehicles" such as barrels and the anticut).
- The `danish_police_live` mod layers correctly over etk800, lansdale, roamer, sunburst2, van and vivace.

## Known gaps / notes
- The catalog lists every folder under `/vehicles/` that has jbeam, including props and trailers. Filtering by `info.json` "Type" can come later.
- Mods in the user `mods/` folder are not auto-mounted. Only the workspace and `extraMods` are, on purpose for now.
- The UI is not checked by automated tests. It needs a manual F5 check (see getting-started.md, "Try it").

## Next step (M1)
1. `LaxJsonParser`: comments, missing or trailing commas, a source map per value, error recovery.
2. `SkimScanner`: top-level part names, `slotType` and byte span per part.
3. `PartIndex` per namespace (`/vehicles/<model>/`, `/vehicles/common/`), with duplicate diagnostics and a disk cache.
4. Integration test: every `.jbeam` in `common.zip` and `etk800.zip` parses, with timings.
