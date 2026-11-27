# Status

_Last updated: 2026-11-27_

## Milestones
| | Milestone | State |
|---|---|---|
| M0 | Skeleton: extension, build, webview, settings, VFS + vehicle picker | ✅ done |
| M1 | SJSON parser with source maps, part index + disk cache, Problems integration | ✅ done |
| M2 | .pc → slot tree → variables → unify → nodes/beams wireframe, part tree, click-to-source | ✅ done |
| M3 | Flexbodies (.cdae) + materials + textures (DDS incl. BC7), unlit | ✅ done (awaiting user's visual check) |
| M4 | Props, light gizmos, per-PBR-layer views | ⏭ next |
| M5 | Paints UI, DAE fallback, live reload for meshes/materials, diagnostics polish | |

## What works now
**Viewer**
- The whole car renders as textured, unlit flexbody meshes on top of the node/beam wireframe.
- **Toolbar:** Meshes / Nodes / Beams / Colour by part / Unbound. "Unbound" shows flexbodies whose node groups are empty, which the game does not draw.
- Clicking a mesh selects its part (yellow wire overlay) and opens its `flexbodies` row in the jbeam. Hover shows the mesh name.
- Part-tree visibility checkboxes hide meshes too.

**M3 pipeline (patrol ETK800, measured)**
- 180 flexbodies → 163 unique meshes (78k verts, 85k tris). The mesh index takes ~0.35 s cold and is then cached. Meshes decode and extract in ~0.3 s.
- Materials come from `*.materials.json` (v1.5 + legacy keys). glowMap light slots resolve to their `off` material. `.png` references resolve to the shipped `.dds`.
- Textures stream on demand: only baseColor + opacity for now. They upload to the GPU still compressed (BC7 sRGB, BC5, BC4, DXT), capped at 2048 px.
- The webview logs its compressed-texture support to the output channel.
- Mod meshes: the police mod's `.dae` files load through the game's compiled cache (`<userFolder>/temp/vehicles/**.cdae`), with a warning if the cache is older than the `.dae`.

## Known gaps / notes
- No props yet (M4). The steering wheel, gauges' needles and light props are missing.
- Wheels are generated at load by the game (pressureWheels) and are not built yet, so wheel/tire flexbodies bound to generated nodes may be missing or show only with "Unbound".
- Vanilla mesh `etkc_engbaycrap` (an ETK800 part) is not found in the etk800/common shapes; it is reported as an error.
- All meshes are drawn double-sided (cheap without lighting, avoids winding issues).
- The direction of non-trivial flexbody `rot` is assumed (DESIGN §2.7); check it on mirrored parts.
- Paint: `instanceDiffuse` materials multiply by `.pc` paint 0. There is no paint UI yet.
- `$>>` component redirects are unsupported. The catalog includes non-car "vehicles".

## Findings in danish_police_live
- `vehicles/vivace/vivace_politi_skins copy.jbeam` duplicates `vivace_skin_politi_patrol` and `vivace_skin_politi_dog`. Which one the game uses is unpredictable.

## Next step (M4)
1. Assemble `props` (func, mesh, idRef/idX/idY, baseRotation, baseTranslation, …). Place them using the ref-node frame (read the C++-facing order in `meshs.lua` processProps).
2. SPOTLIGHT/POINTLIGHT props as cone/sphere gizmos.
3. PBR layer view: a dropdown for full / baseColor / normal / roughness / metallic / AO / opacity / emissive / UV checker. Request each layer's textures on demand.
