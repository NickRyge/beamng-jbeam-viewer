# Status

_Last updated: 2026-11-27_

## Milestones
| | Milestone | State |
|---|---|---|
| M0 | Skeleton: extension, build, webview, settings, VFS + vehicle picker | ✅ done |
| M1 | SJSON parser with source maps, part index + disk cache, Problems integration | ✅ done |
| M2 | .pc → slot tree → variables → unify → nodes/beams wireframe, part tree, click-to-source | ✅ done (awaiting user's visual check) |
| M3 | Flexbodies (cdae) + textures (DDS incl. BC7) | ⏭ next |
| M4 | Props, light gizmos, per-PBR-layer views | |
| M5 | Paints, DAE fallback, live reload, diagnostics | |

## What works now
**Viewer panel**
- Opens from a `.pc` in the Vehicles tree, the ▶ Render button, or Pick Vehicle.
- **3D:**
  - The real node/beam wireframe, unlit, coloured per part.
  - Toggles for nodes, beams and colour-by-part.
  - Hover shows the node/beam id, position and part. Clicking selects the part and opens the jbeam line (zip files open as read-only `beamng-vfs:` docs).
- **Parts tab:** the full slot tree with the chosen part per slot (default, user or empty), node counts and a show/hide checkbox per slot subtree. Click a part name to open its definition, or a slot label to open the slot declaration.
- **Problems tab:** loader diagnostics (missing parts, wrong slot types, failed expressions, dangling beams). Click one to jump to its source.

**Loader (M2)**
- A port of the game's pipeline. See DESIGN.md §2.3 "Resolution as built".
- Vanilla etk800 configs and `854_politi_patrol_A.pc` resolve with **0 errors** in ~200 ms once the index is warm.
- Index: ~3 s cold for common on first use, then cached.

## Known gaps / notes
- `$>>` component redirects are not supported (value dropped, with a warning).
- Wheels are not generated yet (pressureWheels create nodes at load). Wheel hubs show only their declared nodes.
- Only `nodes` and `beams` are assembled. Triangles, flexbodies and props are still to come.
- The catalog includes non-car "vehicles" (props, trailers).
- Mods in the user `mods/` folder are not auto-mounted (workspace + `extraMods` only).
- The UI is not covered by automated tests; it needs a manual F5 check.

## Findings in danish_police_live
- `vehicles/vivace/vivace_politi_skins copy.jbeam` duplicates `vivace_skin_politi_patrol` and `vivace_skin_politi_dog`. Which one the game uses is unpredictable.

## Next step (M3)
1. Fetch and summarise the `.cdae` spec (go.beamng.com/shapeMessagepackFileformat) into `docs/cdae.md`.
2. `MeshIndex` (object name → mesh file, using the cdae `objectNames` header) and `CdaeLoader`.
3. Flexbody assembly: rows → mesh + pos/rot/scale + node ops.
4. `MaterialIndex` (`*.materials.json`), `DdsParser` + BC1/3/4/5/7 decode or upload, unlit textured rendering.
