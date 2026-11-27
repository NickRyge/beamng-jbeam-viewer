# Status

_Last updated: 2026-11-27_

## Milestones
| | Milestone | State |
|---|---|---|
| M0 | Skeleton: extension, build, webview test cube, settings, VFS + vehicle picker | ✅ done |
| M1 | SJSON parser with source maps, part index + disk cache, Problems integration | ✅ done |
| M2 | .pc → slot tree → nodes/beams wireframe, click-to-source | ⏭ next |
| M3 | Flexbodies (cdae) + textures (DDS incl. BC7) | |
| M4 | Props, light gizmos, per-PBR-layer views | |
| M5 | Paints, DAE fallback, live reload, diagnostics | |

## What works now
**UI**
- The Activity Bar **BeamNG Viewer** shows a **Vehicles** tree (mod vehicles starred and first). Click a `.pc` to open a viewer panel.
- A **▶ Render** button sits on `.pc` files.
- Commands: Pick Vehicle, Reload Sources, Show Loaded Sources.

**Viewer panel (still a test cube)**
- The HUD shows the part index for the vehicle dir and common: parts, files, rejected parts, errors, warnings, time and cache hits.

**Parser (M1)**
- Matches the game's SJSON reader (`lua/common/ljson.lua`): commas as whitespace, comments, unquoted keys, `=`, implicit root, the game's number and escape quirks, `null` deleting keys.
- Any syntax error rejects the file, as in the game.

**Index (M1)**
- The skim index records part → file + byte span + slotType per namespace. A vehicle's own dir wins over common. Duplicates are resolved by source priority, with a warning.
- The skim cache lives in the extension's global storage (`skim-cache.json`).
- Measured: etk800 + common (947 files, 4,533 parts) takes ~3 s cold and ~30 ms warm.
- Verified: every jbeam/.pc/materials.json in etk800 + common parses, and the skim spans equal a full parse for every part.

**Problems panel**
- When a workspace opens, every vehicle the mod touches (+ common) is indexed in the background. Errors and warnings in the mod's jbeam files appear in the **Problems** panel and in the "BeamNG Viewer" output.
- Saving a `.jbeam` re-indexes its namespace. Creating or deleting one remounts.

## Findings in danish_police_live
- `vehicles/vivace/vivace_politi_skins copy.jbeam` duplicates `vivace_skin_politi_patrol` and `vivace_skin_politi_dog` from `vivace_politi_skins.jbeam`. Which one the game uses is unpredictable.

## Known gaps / notes
- The catalog includes non-car "vehicles" (props, trailers).
- Mods in the user `mods/` folder are not auto-mounted (workspace + `extraMods` only).
- The skim cache file grows and is never pruned (small: metadata only). Prune it later if needed.
- The UI is not covered by automated tests; it needs a manual F5 check.

## Next step (M2)
1. `PcFile`: format 1/2, `parts`, `vars`, `paints`, `mainPartName`.
2. Port `slotSystem.fillSlots_rec`/`partFitsSlot`: `slots` v1 + `slots2`, defaults, the `.pc` choice. First check how `.pc` keys map to slots (`getChildNodeForSlotId`).
3. `VariableScope` + `ExpressionEvaluator` (`$var`, `$=expr`), then `TableReader` (header rows, scope/row modifiers, `disable`).
4. Assemble nodes and beams (with nodeOffset/nodeMove), render the node cloud + beam lines + a part tree, and click to jump to source.
