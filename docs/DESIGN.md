# BeamNG JBeam Viewer — Design & Handoff

This doc is for any agent or dev who picks up the project. Read it fully before writing code.
Facts marked **[verified]** were checked against the game install (v0.39.x, `D:\Steam\steamapps\common\BeamNG.drive`) or game Lua.
Facts marked **[assumed]** still need checking. When you verify one, update this doc.

## 1. Goal

A VS Code extension that renders a complete BeamNG vehicle for any parts config (`.pc`):
- jbeam nodes and beams
- flexbodies
- props

Sources are the game install plus the mod being worked on, shown together.

Principles:
- **Iterative.** Every milestone (section 7) ends in something runnable and committed.
- **Cheap rendering.** Unlit only (`MeshBasicMaterial`-style): no real lighting, shadows or postFX.
- **Textures are mandatory.** We also need a **PBR layer view**: show any single map (baseColor, normal, roughness, metallic, AO, opacity, emissive) on its own.
- **Everything comes from the files.** The model, meshes, materials and textures all follow from the jbeam/pc/material files. The user never picks a mesh or texture by hand.
- **Forward (top-down) loading,** the way the game does it. We never search backward from a part to find its parent.
- **Props are first-class.** The user manipulates props at runtime (a "prop hijacker") because that's easier than flexbodies, so props get the same treatment as flexbodies: picking, jump-to-source and per-prop toggles.
- **Click to source.** Clicking anything rendered jumps to the jbeam line that defined it.

Non-goals for now:
- Physics simulation and deformation
- Editing or writing back
- Lights that actually emit light (SPOTLIGHT/POINTLIGHT props are shown as gizmos)

## 2. Domain primer

### 2.1 Files and where they live
- **Vanilla vehicles are zipped [verified].** They sit in `<game>/content/vehicles/<model>.zip` (127 zips, some over 600 MB). `common.zip` holds `vehicles/common/**`, with about 880 jbeam, 183 dae+183 cdae and 2963 dds files. Paths inside the zips start with `vehicles/<model>/...`.
- **Mods** live in `%LOCALAPPDATA%/BeamNG/BeamNG.drive/current/mods/`, either as `unpacked/<mod>/` folders (same `vehicles/...` layout) or as zips.
- **The game uses a layered virtual filesystem.** A mod file shadows a game file with the same virtual path. Paths are case-insensitive (Windows) [assumed for VFS lookups]. Normalise to lower case for keys, but keep the original casing for display.

### 2.2 JBeam
- **SJSON [verified, `lua/common/json.lua` → LuaJIT string.buffer; reference grammar `lua/common/ljson.lua`].** The same reader handles `.jbeam`, `.pc` and `materials.json`. Standard JSON parsers (e.g. `ConvertFrom-Json`) reject it.
  - Commas are whitespace, anywhere and in any number.
  - `//` and `/* */` comments. A nested `/*` is an error; an unterminated block comment runs to EOF.
  - Keys may be unquoted (`[A-Za-z0-9_]+`). The separator is `:` or `=`.
  - The root may be implicit (bare `key: value` pairs).
  - Numbers: a leading `+` is allowed, as are `-.5`, `1#INF00` and `Infinity`. A bare `.5` is not.
  - Unknown string escapes (`\u`, `\/`) are kept literally.
  - `null` deletes an object key. Duplicate keys: the last wins.
  - Anything after the root value is ignored.
  - **Any syntax error makes the game drop the whole file.**
  - Implemented in `src/jbeam/parse/sjson.ts`, with tests in `test/sjson.test.ts`.
- A `.jbeam` file is a dictionary of `"partName": { ... }`. Each part has `information`, `slotType` (string, or array), `slots` (v1) or `slots2` (v2), and sections: `nodes`, `beams`, `triangles`, `flexbodies`, `props`, `variables` and many more.
- **A part fits slots of its `slotType`. The slots themselves are declared by some other part, usually in another file.** One file is never enough on its own.
- **Table sections** (`nodes`, `beams`, `flexbodies`, `props`, `slots`, `variables`, ...) work like this:
  - The first row is a header, e.g. `["id","posX","posY","posZ"]`.
  - Each later row is an array.
  - An object on its own line is a **scope modifier**, e.g. `{"group":"body"}` or `{"nodeWeight":3}`. It applies to the rows that follow and stays active until it is reset (e.g. `{"group":""}`).
  - An object at the end of a row is a **row modifier** and applies to that row only.
  - Header names ending in `:` are references to other sections (`"id1:"` means a node id).
  - `{"disable":true}` ... `{"disable":""}` skips rows.
- **Variables:**
  - A `variables` table declares `$name` with a default/min/max.
  - The `.pc` `vars` override the defaults.
  - A string value `"$name"` is replaced by the variable.
  - `"$=expr"` is an expression (a Lua-like subset; `..` concatenates strings).
  - Game source: `lua/common/jbeam/variables.lua` and `expressionParser.lua`.
- **Slot modifiers.** A slot row can carry `nodeOffset`, `nodeMove`, `nodeRotate` and `variables` (e.g. `$prefix`). These apply to the child part and everything below it. `nodeOffset` X is mirrored; `nodeMove` is not.

### 2.3 Slot system: how the game loads [verified, `lua/common/jbeam/io.lua`, `slotSystem.lua`]
1. **Index phase** (`io.startLoading(dirs)`):
   - `dirs = {'/vehicles/<model>/', '/vehicles/common/'}` (`loader.lua:468`).
   - The game parses every `*.jbeam` in those dirs, recursively.
   - It builds, per namespace (`/vehicles/<x>/`), the maps `partFileMap[ns][partName] = file`, `partSlotMap[ns][slotType] = [partNames]` and `partNameMap`.
   - A duplicate part name in the same namespace is logged as an error.
2. **Resolve phase** (`slotSystem.findParts`):
   - `getPart(mainPartName)` checks the namespaces in `dirs` order, so the vehicle dir wins over common.
   - From the root it walks forward with `fillSlots_rec`.
   - For each slot of the current part, it picks the part named by the config, or else the slot's default.
   - The output is `chosenPartsTree`, `slotPartMap` (slot path → part) and `activeParts` (part path → part).
   - Recursion stops at 50 levels.
3. **Fit rules** (`partFitsSlot`):
   - slots v1: `part.slotType == slot.type`.
   - slots2: the part's slotType must be in `slot.allowTypes` and not in `slot.denyTypes`.
4. **Merge phase:** `unifyParts`, then `sectionMerger.lua`, `tableSchema.lua` and `sections/*.lua` (`nodeBeam`, `meshs`, `paints`, ...).

**What "forward loading" means for us.** It does NOT mean skipping the index. Going down the tree needs `partName → file` lookups, and those need an index. The index is a single cheap pass, cached and invalidated per file. After that, resolving never searches backward: root, then slots, then children.

**Optimisation over the game.** The index records each part's **byte span** in its file. Resolving then fully parses only the parts that were chosen, not every part in common.

**Resolution as built (M2) [verified, ported from `slotSystem.lua`, `variables.lua`, `tableSchema.lua`, `utils.lua`, `loader.lua`]:**
- **Pipeline order:** `findParts` → `getAllVariables` → `processComponents` (pre-order journal) → `processParts` → `unifyPartJournal` (post-order) → `tableSchema` → `nodeBeam`.
- **Slots:** `slots` (v1) are converted to slots2 (`name = type`, `allowTypes = [type]`).
  - The game iterates slot rows with Lua `ipairs`, so rows after a modifier dict or a disabled row are silently dropped. We copy that and warn.
- **`.pc` lookup:** `parts[slotId]`, then `parts[slotPath]`. `"none"` or `""` leaves the slot empty. `partsTree` (nested `children`) is also supported.
  - If the chosen part has the wrong slot type, or is missing, the slot falls back to its default.
- **slotOptions:** every key of a slot row except name/type/allowTypes/denyTypes/default/description/maxRecursion. They accumulate down the tree; `coreSlot` and `variables` are removed once a part is chosen.
- **unifyParts:** puts `{...slotOptions, partOrigin, partPath}` before a child's rows and a `""` reset after them. That's how `nodeOffset` reaches node rows and how each row knows its part.
- **Variables:**
  - All declared variables are global (`.pc vars` override defaults; values are clamped).
  - Slot `variables` add per-subtree scope.
  - A missing variable becomes nil, which cuts a table row short (Lua ipairs).
- **`$components`:** dicts merged from all parts into the root and readable in expressions (`$components.x`). `$>>` redirects are not supported yet.
- **Expressions:** Lua 5.1 with math.* flattened (`floor`, not `math.floor`), plus round/clamp/case/… We interpret them ourselves (`expression.ts`); there is no eval.
- **Node ops:** `nodeRotate##`/`nodeOffset##`/`nodeMove##` run in index order. `nodeOffset.x` is mirrored by `sign(posX)`, so centre nodes get no X offset. BeamNG's `vec:setRotate(q)` rotates by the **conjugate** of q; ported as is.
- **Vanilla data has dangling beams.** For example, `etk800_body_sedan` has beams to node `f11`, which is commented out. The game drops these with a warning, and so do we.
- **Measured:** the ETK800 patrol config resolves in ~200 ms after indexing (597 nodes, 4,198 beams, 165 slots).

**Index rules as built (M1):**
- The game ignores parts without a valid `slotType`. We do the same and add a diagnostic.
- A file with a syntax error loses all its parts. We list them under `rejected` (shown, never used).
- Duplicate part names in one namespace: the game's winner depends on Lua hash order. We pick the higher-priority source (mod over game) and warn.
- Measured on etk800 + common: 4,533 parts, cold index ~3 s (common is 2.7 s of that), warm ~30 ms via the skim cache. Skim spans matched a full parse for every part.

### 2.4 `.pc` (parts config) [verified on `vehicles/etk800/854_politi_patrol_A.pc`]
- Plain JSON (strict, so far).
- `format: 2` files have `mainPartName`, `mainPartPath`, `model`, `licenseName`, `paints[]` (`baseColor`, `metallic`, `roughness`, `clearcoat`, ...), `parts` and `vars`.
- In the file we checked, `parts` is a **flat map from slot id to part name** (`"etk800_body": "etk800_body_wagon"`). An empty string means the slot is left empty. That's ambiguous when a slot id appears twice in the tree. `mainPartPath` and the `path` handling in `fillSlots_rec` suggest a **path-keyed variant** too [assumed, check `getChildNodeForSlotId` in `slotSystem.lua:253` onward].
- Older `.pc` files have no `format` field (format 1) [assumed, handle both].
- `model` names the vehicle dir. `mainPartName` is the root part.

### 2.5 Flexbodies
- Header: `["mesh", "[group]:", "nonFlexMaterials"]`. A row looks like `["mesh_name", ["grpA","grpB"], [], {modifiers}]`.
- `mesh` is an **object name inside a mesh file** (dae/cdae) found in the vehicle dir or common. It is not a file name.
- The mesh is modelled **in place in vehicle space**. Nodes only deform it, so at rest we draw it as modelled.
- Then apply `pos`, `rot` (degrees, intrinsic Euler +Z +X +Y), `scale`, plus the inherited `nodeOffset`/`nodeMove`/`nodeRotate` (unless `ignoreNodeOffset`).
- `materialOverride` swaps materials.
- **Rest-pose rule:** a flexbody with missing groups or nodes disappears in-game. Flag it instead of hiding it.

### 2.6 Props
- Header: `["func","mesh","idRef:","idX:","idY:","baseRotation","rotation","translation","min","max","offset","multiplier"]`.
- **The local frame** comes from three nodes: `idRef` is the origin, `idX` sets the X axis, `idY` sets the Y axis, and Z is derived.
- `baseRotation` uses intrinsic Euler -X -Z +Y.
- `rotation`/`translation` are per unit of `func`. At rest `func = 0`, so they are ignored at first. An optional slider could drive `func`.
- Optional fields: `baseTranslation`, `baseTranslationGlobal`, `baseRotationGlobal`, `translationGlobal`, `materialOverride`, `optional`.
- `mesh: "SPOTLIGHT"|"POINTLIGHT"` are lights. Draw them as cone or sphere gizmos using `lightInnerAngle`/`lightOuterAngle`/`lightRange`/`lightColor`.
- [assumed] Like flexbodies, the prop mesh is modelled in place, and the frame matters only for runtime motion. Check against the game's prop code (search `lua/vehicle/props.lua` or the C++ docs) before relying on it.

**Props as built [verified where marked]:**
- **Rest pose = the modelled pose [verified].**
  - Prop meshes have their own origin/pivot and orientation in the shape (the `etk800_steer` node sits at the wheel centre, tilted ~70°; its verts are local and flat).
  - `test/integration/propfit.probe.test.ts` fits every combination of ref frame (3 constructions, transposed or not) × Euler order × signs against 9 vanilla props. None reproduces the modelled orientation (best error ≈ 1.4 per prop). The sun visors have `baseRotation` 0 but a tilted model.
  - So at func = 0 the game keeps the modelled transform. `baseRotation` only sets the axes that `rotation` (per func unit) turns around.
- **`baseTranslation`:** moves the mesh origin to idRef + offset in the ref frame (docs): X towards idX, Y towards idY (orthogonalised), Z = Y × X (as in `meshs.lua`; matches the docs' "Y down, Z backwards" example). Metres, except SPOTLIGHT x/y, which are fractions of the idX/idY distances.
- **`baseTranslationGlobal`:** moves the mesh origin to that vehicle-space point, after node ops (`meshs.lua`).
- **Relocated props (`baseTranslation`) are re-oriented [verified: vanilla wheels + police spotlight]:** `M = F · Rx(−90°) · Rx(−bx) · Rz(−bz) · Ry(−by)`, applied to the mesh's **object-local** geometry. The axis swap is on the frame side, so the Euler angles act in the mesh's own axes (bz = yaw when the frame's Y is vertical). The spotlight (y = −177.109) only stands upright with this form and with −by; the author's 2.89° tweak cancels the ref nodes' 2.9° slope (`test/integration/spotfit.probe.test.ts`).
  - F = [X → idX, Y → idY orthogonalised, Z = X × Y]. It is right-handed, unlike the translation frame, which has Z = Y × X.
  - Evidence 1 (`test/integration/steerfit.probe.test.ts`): etk800 uses the same ref nodes and baseRotation for its in-place wheel and for the common wheels `steer_01a…05a` (modelled flat at the origin). M reproduces the in-place wheel's dish and spoke directions for all 6 to within ~2°.
  - Evidence 2: the police spotlight stand (modelled hanging below its origin) comes out vertical (0.999). An earlier form with the swap on the mesh side matched the wheels but tilted the spotlight ~42°.
  - `baseRotationGlobal` = `Ry(y) · Rz(−z) · Rx(x)` [verified on 220 vanilla lights across 11 vehicles; Z negated like the local form] (`test/integration/lightfit2.probe.test.ts`).
  - Implemented in `src/jbeam/math/propTransform.ts` (unit tests: `test/propTransform.test.ts`). The webview places the geometry as `translate(pos) · M · inverse(nodeMatrix)`.
  - The police mod's spotlight meshes are modelled at the origin, partly below z = 0. Without this rotation, their lamp parts sat inside the roof.
- **Lights** (SPOTLIGHT/POINTLIGHT): marker spheres; spotlights get an optional cone (outer angle) along **local +Y of their rest rotation** [verified: front lights forward, rear back, signals outward on 220 vanilla lights; 7/8 police-mod ref-frame lights].

**Wheels:** `pressureWheels` and the other wheel sections generate nodes at load. Those nodes take the row's `group`/`hubGroup`/`hubcapGroup`, so flexbodies on those groups (tires) count as bound even though we don't generate the nodes yet.

### 2.7 Meshes: the .dae → .cdae shift
- Every vanilla mesh ships as **both `.dae` and `.cdae`** [verified, etk800.zip and common.zip]. Example: `etk800.dae` is 46 MB, `etk800.cdae` is 12 MB.
- `.cdae` is **MessagePack**. Its header map holds `info` (a "this is a binary file" note pointing at https://go.beamng.com/shapeMessagepackFileformat), `compression`, `bodysize` and **`objectNames`** (a list of mesh object names) [verified from bytes]. `objectNames` lets us build the mesh index without decoding the geometry.
- BeamNG is moving away from DAE: Blender has dropped official Collada support. **Design for cdae first. Treat DAE as legacy, used for mod-authored meshes.** Keep `IMeshLoader` pluggable for later formats (glTF/other) [assumed future].
- Mesh lookup: object name → file, across `vehicleDir` then common (same order as parts).
- **DAE reader [verified] (`src/mesh/dae.ts`):** object = node name; material = `library_materials` name; world matrix from the node chain; `Y_UP` converted; **V flipped** (`v' = 1 − v`) to match the cdae. Matches the compiled cdae (triangle counts, positions < 2e-5 m, UVs < 1e-7) on vanilla etk800 and all 69 police-mod objects (`test/integration/dae.test.ts`). Used for loose `.dae` files without a `.cdae` beside them (mods); vanilla keeps the faster cdae.

**As built (M3) [verified]:**
- The format is summarised in `docs/cdae.md`.
- **Flexbody placement** (`meshs.lua`):
  - Only flexbodies whose node groups contain nodes are drawn (`_group_nodes`). Others show only with the "Unbound" toggle.
  - Transform: `v' = rotateBeam(scale·v, quatFromEuler(-rot)) + pos`, with node ops composed via `getFlexbodyPosRotAfterNodeRotateOffsetMove`. Its `nodeOffset.x` is mirrored by `sign(flexbody pos.x)`.
  - The rotation direction for non-trivial flexbody `rot` is [assumed], following the nodeRotate math; check it on a mirrored wheel.
- **glowMap:** light meshes use placeholder material slots (`etk800_signal_R`, `hansch_politi_light_1`, …). The jbeam `glowMap` section maps each slot to real materials, and we render the `off` material.
- **Skins [verified, `sections/licenseplatesSkins.lua` + vanilla/mod materials]:**
  - A part whose slotType contains `skin_` or is `paint_design` sets a skin (`skinName` or `globalSkin`; slot = `skinType`, else the slot type, with paint_design meaning `skin`).
  - Each mesh material `M` is replaced by `M.<slot>.<name>` if any materials.json defines it, e.g. `etk800.skin.politi_patrol` or `etk800_gauges.skin_gauges.metric`. Skin materials live wherever modders put them (`politi/skin/skin.materials.json`); all `*materials.json` under the vehicle dir and common are indexed.
  - Skins are collected from the individual parts before unify, and a paint_design skin wins over the main part's `globalSkin` (e.g. `dynamicTextures`).
- **Layered materials:** `activeLayers >= 2` means stage 1 (e.g. a skin livery) is composited over stage 0 by its base-colour alpha × opacity map. `<map>UseUV` (`diffuseMapUseUV` for base colour) selects the second UV set (cdae `tverts2`). The viewer composites base colour, roughness and metallic for up to 2 layers.
- **Render targets:** texture paths starting with `@` (`@etk800_screen`, license plates) are runtime textures and are skipped.

### 2.8 Materials and textures
- Material files are `*.materials.json` (e.g. `main.materials.json`), in the vehicle dir and in common. Older content may use TorqueScript `materials.cs` [assumed, check].
- Each entry: `"name"`, `"mapTo"`, `"class":"Material"`, `"version": 1.5`, and `"Stages": [4 stage objects]`.
- Stage map keys [verified in mod]: `baseColorMap`, `normalMap`, `roughnessMap`, `metallicMap`, `ambientOcclusionMap`, `opacityMap`, `emissiveMap`.
- Stage factors: `baseColorFactor`, `roughnessFactor`, `metallicFactor`, `emissiveFactor`, `emissiveIntensityNits`.
- Flags: `translucent`, `alphaTest`/`alphaRef`, `doubleSided`, `translucentBlendOp`, `instanceDiffuse`, `dynamicCubemap`.
- Further map types per the docs, keys unconfirmed: detail maps, color palette, clear coat.
- The DAE/CDAE material symbol is matched against `mapTo` (or `name`) to pick the material.
- Map paths are absolute virtual paths (`/vehicles/common/...`) or relative. Naming convention is `*.color.dds`, `*.normal.dds`, `*.data.dds` (packed) [assumed packing].
- **DDS formats found in etk800 [verified]:** BC7 (DXGI 99, sRGB), DXT5, DXT1, ATI2/BC5, BC4U and BC5U. three.js `DDSLoader` handles only DXT1/3/5, so we need our own DDS parser. Upload compressed when the WebGL extension exists (`WEBGL_compressed_texture_s3tc(_srgb)`, `EXT_texture_compression_rgtc`, `EXT_texture_compression_bptc`; VS Code's Chromium/ANGLE on Windows should expose them [assumed]). Otherwise decode on the CPU (BC7 decoder in WASM/JS).
- Paints: materials with `instanceDiffuse` or colour-palette maps take colour from `.pc` `paints[0..2]`.

## 3. Architecture

There are two runtimes.

**Extension host (Node):** I/O, parsing, resolving, assembling and texture/mesh decoding. It sends a compact scene description and binary buffers to the webview.

**Webview (three.js):** rendering only. It owns no BeamNG logic.

```
.pc ─► VehicleConfig ─► SlotResolver(PartIndex) ─► PartTree
                                                   │
                     VariableScope ◄───────────────┤
                                                   ▼
                              Assembler(sections) ─► AssembledVehicle
                                                   │  (nodes, beams, flexbodies, props, all with SourceSpan)
                                                   ▼
                    MeshIndex/MeshLibrary + MaterialIndex/TextureCache
                                                   ▼
                                  SceneBuilder ─► SceneMessage ─► Webview renderer
```

### 3.1 Module and class responsibilities (the "class diagram")

**`vfs/`**
- `IFileSource { id, label, priority; list(dirPrefix, glob): VPath[]; read(vpath): Buffer; stat(vpath): {size, mtime} }`
- `LooseDirSource(rootDir)`: unpacked mod or loose game folders.
- `ZipSource(zipPath)`: reads only the central directory and pulls single entries on demand (`yauzl` random access). **Never extract whole archives.** Keep the handles open in a pool.
- `VirtualFS(sources[])`: layered by priority (open mod > other mods > game). `resolve(vpath)` returns the top-most hit plus which source it came from. Keys are normalised to lower case.
- `VPath`: a normalised `/vehicles/...` string.

**`jbeam/parse/`**
- `LaxJsonParser`: tokenizer plus recursive descent.
  - Accepts comments, missing or trailing commas, and the number forms `jsonReadFile` accepts.
  - Outputs plain JS values **and** a parallel `SourceMap` (value path → `{file, line, col, offset, length}`).
  - Collects errors and recovers. It never throws on a whole file.
- `SkimScanner`: a fast mode that reads only the top-level keys of a jbeam file and, for each part, its `slotType` and byte span, skipping the other bodies. The index uses it.

**`jbeam/index/`**
- `PartIndex`:
  - `namespace → partName → PartRef{vpath, span, slotTypes[], source}`
  - `namespace → slotType → partName[]`
  - Built per namespace (`/vehicles/<model>/`, `/vehicles/common/`) with `SkimScanner`.
  - Logs duplicates as diagnostics.
  - `getPart(name, nsOrder)` follows the same order as the game.
  - Persistent cache on disk (`context.globalStorageUri`), keyed by source fingerprint (zip mtime+size, or per-file mtime for loose files). It's invalidated per file by watchers.
- `PartStore`: given a `PartRef`, parses only that span (LRU cache) and returns `RawPart` plus its `SourceMap`.

**`config/`**
- `PcFile.load(vpath) → VehicleConfig { format, model, mainPartName, mainPartPath, parts: Map<slotIdOrPath, partName>, vars, paints[] }`. It also produces a synthetic default config (root only, all slot defaults) for "render model with defaults".
- `VehicleCatalog`: lists models (zips and mod dirs) and their `.pc` files, for a picker UI.

**`jbeam/resolve/`**
- `SlotDef { id/type, allowTypes[], denyTypes[], default, description, options{nodeOffset,nodeMove,nodeRotate,variables,coreSlot,...} }`. It normalises v1 `slots` and v2 `slots2` the way `io.processSlotsDestructive` does.
- `SlotResolver.resolve(config) → PartTree`. It ports `fillSlots_rec` and `partFitsSlot`, with a 50-level cap and cycle guard.
- `PartNode { slotId, slotPath, partName|null, partRef, slotOptions(accumulated), children[], diagnostics[] }`
- `VariableScope`: collects `variables` declarations across chosen parts, applies `.pc` vars, then layers slot-option variables as it walks down (`$prefix`...).
- `ExpressionEvaluator`: a safe evaluator for the `$=` subset. Port the grammar from `expressionParser.lua`. Never use `eval`.

**`jbeam/assemble/`**
- `TableReader`: header rows, scope modifiers (inherited and reset), row modifiers, `disable`, and conversion of rows to objects. It keeps a `SourceSpan` per row. Port from `tableSchema.lua`.
- `Assembler.build(partTree) → AssembledVehicle`. The order follows the game (`unifyParts`, then `sectionMerger`). Applies node offset/move/rotate.
- `AssembledVehicle`:
  - `nodes: Map<id, JNode{id, pos:Vec3, group[], flags, src}>`
  - `beams: JBeam[] {a, b, type, src}`
  - `flexbodies: FlexbodyInst{mesh, groups[], nonFlexMaterials[], pos, rot, scale, nodeTransform, materialOverride, partName, src}`
  - `props: PropInst{func, mesh, idRef, idX, idY, baseRotation, baseTranslation, rotation, translation, min, max, light?:{...}, materialOverride, partName, src}`
  - `diagnostics[]`
- Other sections (triangles, wheels, ...) wait for later milestones. Wheels are a big one, because wheel nodes are generated from `pressureWheels`.

**`mesh/`**
- `IMeshLoader { canLoad(vpath); listObjects(vpath): string[]; loadObject(vpath, name): MeshData }`
- `CdaeLoader`: MessagePack (`@msgpack/msgpack`). Format spec: go.beamng.com/shapeMessagepackFileformat (fetch and summarise into `docs/cdae.md` before implementing).
- `DaeLoader`: streaming XML. It must handle 46 MB files and Z-up.
- `MeshIndex`: object name → `{vpath, loader}`. Order is vehicle dir, then common. When a `.dae` and `.cdae` sit side by side, prefer `.cdae`.
- `MeshData { positions: Float32Array, normals?, uv0, uv1?, indices, submeshes[{materialName, start, count}], localTransform }`. Vehicle space, BeamNG axes (Z up, -Y forward).

**`material/`**
- `MaterialIndex`: scans `*.materials.json` in the vehicle dir and common (and `materials.cs` if needed). Maps `mapTo`/`name` → `MaterialDef`.
- `MaterialDef { name, mapTo, version, stages[4]: Stage{maps: Record<LayerKind, VPath>, factors}, flags }`
- `LayerKind`: `baseColor | normal | roughness | metallic | ao | opacity | emissive | clearCoat | detail…`
- `TextureCache`: VFS read, then a `DdsParser` (header, DX10 header, mips), then output either `{format, mips[]}` compressed or RGBA8 from `BcnDecoder`. It also loads png/jpg. Keyed by vpath, with an LRU size cap.
- `PaintResolver`: maps `.pc` paints onto instanced/palette materials.

**`scene/`** (host side)
- `SceneBuilder`: turns `AssembledVehicle` + meshes + materials into a `SceneMessage`, made of draw items `{id, kind: flexbody|prop|nodeCloud|beamLines|gizmo, meshRef, transform, materialRef, partName, src}` plus binary buffers moved with `postMessage` transferables or `asWebviewUri`.

**`webview/`** (three.js)
- `Renderer`: a single unlit material family. It's a custom `ShaderMaterial` with a uniform `layerMode` that chooses which map to show, plus a debug "uv checker" mode.
  - `full`: baseColor × factor, alpha/opacity, an emissive add, and a cheap fake shade (N·V) so shapes still read. No lights.
  - Single-layer modes:
    - `normal`, `roughness`, `metallic`, `ao`, `opacity`: the raw map.
    - `emissive`: the map × factor.
    - A missing map shows its factor as a flat colour plus a "no map" tint.
- `Picking`: a GPU id-buffer or raycast. Click sends `{reveal: src}` to the host, which opens the editor at the line.
- `Panels`: a part tree (toggle per part or slot), a layer dropdown, toggles for nodes, beams, flexbodies, props and light gizmos, and a diagnostics list.

**`extension/`**
- Commands: `beamngViewer.renderConfig` (on a `.pc`), `beamngViewer.renderPart` (render the vehicle containing this part, using defaults or the last `.pc`), `beamngViewer.pickVehicle`.
- CodeLens "▶ Render" on `.pc` files.
- `ViewerPanel`: one per vehicle.
- Settings: `beamngViewer.gamePath`, `beamngViewer.userFolder` (default `%LOCALAPPDATA%/BeamNG/BeamNG.drive/current`), `beamngViewer.extraMods[]`, `beamngViewer.preferCdae`.
- `FileWatcher`: a jbeam/material/mesh change invalidates the index entry or caches and triggers an incremental re-render.

### 3.2 Host ↔ webview protocol (`protocol/messages.ts`)
- Host → webview: `scene/init`, `scene/patch`, `texture/data`, `mesh/data`, `diagnostics`, `config/list`.
- Webview → host: `ready`, `reveal{src}`, `setLayer`, `togglePart{slotPath}`, `requestTexture{vpath}` (textures load lazily, visible first).
- Keep it versioned and typed in one file that both sides import.

## 4. Data and axis conventions
- BeamNG world: **Z up, the vehicle faces -Y** [assumed; confirm against nodes of the front bumper (negative Y)]. Units are metres.
- three.js is Y-up. Convert in one place (a root `Group` rotated −90° about X). Don't sprinkle axis swaps around the code.
- Euler conventions differ per field (flexbody rot: +Z +X +Y; prop baseRotation: -X -Z +Y). Implement them as named helpers in `math/euler.ts` with unit tests.

## 5. Tech choices
- TypeScript (strict). `esbuild` bundles the host and webview separately. `vitest` for tests.
- Dependencies: `three`, `yauzl`, `@msgpack/msgpack`, a SAX XML parser (`saxes`), and a BC7 decoder (pick a WASM one; spike it in M3).
- **Test fixtures:** small handwritten jbeam and pc files in `test/fixtures`. Integration tests read the real game install when `BEAMNG_GAME_PATH` is set and skip otherwise. Never commit game assets.

## 6. Performance budget (targets)
- First index of common plus one vehicle: under 3 s cold, under 300 ms warm (disk cache).
- Resolve plus assemble one `.pc`: under 500 ms.
- First textured frame: under 5 s. Textures stream in after the geometry.
- Webview memory: prefer compressed GPU textures, and cap mip levels if needed.
- Skin editor: 60 fps while dragging shapes. Measured inside VS Code (2026-11-29, the probe in `npm run test:vscode`): small shape 4.2 ms/frame, large shape (40 % of the image height) 12.5 ms, background slider 4.2 ms (45.8 ms before the background moved into the shaders (2026-11-29: the canvases hold only the layers, premultiplied, and both views blend the background colour/metallic/roughness in from uniforms, in sRGB like the 2D canvas; a background change uploads nothing)).
- **Live canvas → WebGL uploads (verified 2026-11-29):** uploading a GPU-backed 2D canvas reads it back first (~60 ms/frame for three 2048×1024 canvases into two contexts); `willReadFrequently` canvases avoid that, and only the changed rectangle is uploaded (`copyTextureToTexture` with a region = `texSubImage2D`). Each WebGL context holds its own copy, so every upload is paid twice (car + flat view). A texture whose canvas changes size must be `dispose()`d: three allocates immutable storage once, and a different-size upload fails silently, leaving the old image on the GPU.
- **Webview keys reach VS Code (verified 2026-11-30, VS Code 1.148 `webview/browser/pre/index.html`):** every keydown in a webview is forwarded to the workbench whether or not the page handles it (`preventDefault` does not stop it), so a Ctrl shortcut that VS Code binds (Ctrl+G = Go to line) fires there too. The skin editor uses plain letters (G / Shift+G) for its own commands. Ctrl+C/V/X are not forwarded as keys: the webview blocks them and VS Code runs its clipboard command back in the page (`execCommand`), which fires a normal `paste` event with the clipboard's files, but only if the webview is focused (`activeWebview.isFocused`). Copy/cut additionally need Chromium's user activation (a real key press just before) and a cancelled `beforecopy`/`beforecut` when no text is selected; a copy command run by a test without a key press never reaches the page (verified 2026-11-30), paste has no such rule.

## 7. Milestones (each one is committed and shown to the user)
- **M0 ✅. Skeleton.** Extension scaffold, build, a webview with a spinning three.js test cube, settings, and a `VirtualFS` that lists game vehicles from the zips. *Done when:* `F5`, then "Pick vehicle", lists the models.
- **M1 ✅. Parse and index.** `LaxJsonParser` with source maps, `SkimScanner` and `PartIndex` with a disk cache. *Done when:* every jbeam in `common.zip` and `etk800.zip` parses, and the duplicates/errors report matches the game log behaviour.
- **M2 ✅. Resolve and wireframe.** `PcFile`, `SlotResolver`, `VariableScope`, `ExpressionEvaluator`, `TableReader`, and the nodes+beams part of `Assembler`. The webview shows the node cloud, beam lines and part tree, and clicking jumps to source. *Done when:* `854_politi_patrol_A.pc` renders the whole ETK800 node/beam structure, mod parts included.
- **M3 ✅. Flexbodies and textures.** `CdaeLoader` (after summarising the spec), `MeshIndex`, `MaterialIndex`, `DdsParser` plus BC decode/upload, unlit `full` mode. *Done when:* the patrol ETK800 shows with its body textures, including mod skin materials.
- **M4 ✅. Props and layer views.** `PropInst` placement, light gizmos, the per-layer shader modes and the UV checker.
- **M5. Paints, DAE fallback and live reload.** `.pc` paints, `DaeLoader` for mod meshes, file watchers with incremental updates, and a diagnostics panel.
- Later: wheels (generated geometry), triangles, a `func` slider for props, maybe an integration with the prop hijacker, and editing.

## 8. Open questions and risks
1. ~~`.pc` `parts` keys~~: resolved. Slot id first, then slot path, plus `partsTree` (see §2.3).
2. ~~The cdae spec details~~: resolved, see docs/cdae.md.
3. Mesh lookup when two files define the same object name: which one wins?
4. Whether props really are modelled in place (section 2.6).
5. How mod zips (not unpacked) get layered: does the VFS priority order match the game's mod order?
6. Which compressed-texture WebGL extensions the VS Code webview exposes on the user's GPU.
7. The repo layout of the mod being developed: `danish_police_live` (unpacked) is the first real test case.

## 9. Reference paths (game install)
- `lua/common/jbeam/io.lua`: index and part cache (`startLoading`, `getPart`, `_updateGlobalCache`).
- `lua/common/jbeam/slotSystem.lua`: `findParts`, `fillSlots_rec`, `partFitsSlot`, `unifyParts`.
- `lua/common/jbeam/loader.lua`: `loadVehicleStage1`, vehicle dirs `{vehicleDir, '/vehicles/common/'}`.
- `lua/common/jbeam/{variables,expressionParser,tableSchema,sectionMerger,materials}.lua`.
- `lua/common/jbeam/sections/{nodeBeam,meshs,paints,wheels}.lua`.
- Docs: https://documentation.beamng.com/modding/vehicle/ (intro_jbeam, partslotsystem, sections/flexbodies, sections/props, sections/variables), https://documentation.beamng.com/modding/materials/materials_1.5/
