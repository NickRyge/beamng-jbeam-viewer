# BeamNG handbook (for agents continuing this work)

Everything learned while building this viewer and working on the `danish_police_live` mod, in one place.
Read this to get up to speed on BeamNG itself. `DESIGN.md` §2 has the exact loader rules; this file is the wider picture plus the traps.

Tags: **[verified]** = checked against game source or real data (test or probe named). **[assumed]** = believed, not proven. **[game ver]** = may change with BeamNG updates (current: v0.39.x, Nov 2026).

---

## 1. Where things are

| What | Path |
|---|---|
| Game install | `D:\Steam\steamapps\common\BeamNG.drive` (setting `beamngViewer.gamePath`) |
| Vanilla vehicles | `<game>/content/vehicles/<model>.zip` (127 zips; `common.zip` = `vehicles/common/**`) |
| Game Lua (source of truth) | `<game>/lua/` — loose files, readable. `lua/common/jbeam/*` is the vehicle loader |
| Shaders | `<game>/shaders/common/**` — loose HLSL, readable |
| User folder | `%LOCALAPPDATA%\BeamNG\BeamNG.drive\current` |
| Mods | `<user>/mods/unpacked/<mod>/` (folder) or `<user>/mods/*.zip` |
| Game's compiled mesh cache | `<user>/temp/vehicles/**.cdae` — the game compiles mod `.dae` files here on spawn |
| The mod | `<user>/mods/unpacked/danish_police_live` (git repo, branch `CameraSpotlight`) |
| This viewer | `C:\Users\Ryge\source\repos\beamng-jbeam-viewer` (branch `main`) |
| Official docs | https://documentation.beamng.com/modding/vehicle/ and `/modding/materials/materials_1.5/` |

**The C++ engine is closed.** Anything not in Lua, shaders or JSON is a black box; behaviour there must be inferred by fitting against vanilla data (see §9).

**The VFS.** The game mounts game zips, then mods, into one virtual tree. A mod file with the same virtual path shadows the game's. Paths are case-insensitive. Every path inside a zip or mod starts with `vehicles/<model>/...`.

## 2. Vehicle anatomy

- `vehicles/<model>/` holds: `*.jbeam` (parts), `*.pc` (configs), `info.json` (+ `info_<config>.json`), `*.materials.json`, meshes (`.dae`/`.cdae`), textures, optional `lua/`, `inputmaps/`, `input_actions*.json`.
- `info.json` `"Type"`: Car 28, Truck 11, Heavy Machinery 2, Prop 68, Trailer 14, Traffic 1, Debug 1 (vanilla) [verified]. Props/trailers are "vehicles" too.
- **Axes:** Z up, metres. The front of the car is −Y [assumed; consistent with every headlight pointing −Y]. So the car's **left is +X** (right-handed), and left-side nodes (suffix `l`) have positive x [verified 2026-12-06: the police mod's `polSpot1l` sits at x = 0.17]. Blender is also Z up.
- **Namespaces:** a vehicle loads parts from exactly `/vehicles/<model>/` and `/vehicles/common/`, in that order (`loader.lua`). Nothing else is visible to it, so a part in another vehicle's folder can never be used.

## 3. JBeam and configs (summary — details in DESIGN §2.2–2.4)

- **SJSON, not JSON.** Commas are optional whitespace, comments, unquoted keys, `=` separator, `null` deletes a key, `1#INF00` is a number, trailing junk ignored. **One syntax error drops the whole file silently** (all its parts vanish). Never validate jbeam with `ConvertFrom-Json`/`JSON.parse` — use `src/jbeam/parse/sjson.ts`.
- **Parts and slots.** A part declares `slotType`; some *other* part declares the slot. Loading = index every part name → file once, then walk from `mainPartName` down the slots, picking what the `.pc` names or the slot default.
- **Tables** are header row + rows; lone `{}` rows are sticky scope modifiers (`{"group":"x"}` until `{"group":""}`), trailing `{}` in a row are row modifiers.
- **Variables** (`$name`, `"$=expr"`) and `$components` are resolved before tables. Expressions are a Lua subset; we interpret them ourselves (no eval).
- **Slot modifiers** `nodeOffset` (X mirrored by sign of posX), `nodeMove`, `nodeRotate` cascade to the whole subtree. BeamNG's `vec:setRotate(q)` rotates by the **conjugate** of q.
- **Lua `ipairs` semantics leak into data**: a nil (missing variable, disabled row) silently truncates a row or a slot list. Port the quirk, warn about it.
- **`.pc`** is strict JSON: `model`, `mainPartName`, `parts` (slot id → part; `""`/`"none"` = empty), `vars`, `paints[0..2]`. Newer files may use `partsTree`.
- **Duplicates**: two parts with the same name in one namespace → game picks by Lua hash order (unpredictable). Found in the mod: `vivace_politi_skins copy.jbeam` duplicates two skin parts.
- **Vanilla data is not clean**: dangling beams to commented-out nodes (`etk800_body_sedan` → `f11`); mesh `etkc_engbaycrap` referenced but defined nowhere. The game warns and carries on; so should we.

## 4. Meshes

- **Flexbodies** reference a mesh **object name** (not a file). Lookup: every shape file in the vehicle dir, then common. The mesh is modelled in place in vehicle space; nodes in its `[group]` deform it. No nodes in its groups → invisible in game.
- **Props** (`props` section) are rigid meshes driven by a `func` (steering, needles, spotlight). Rest-pose math is non-obvious and was fitted against vanilla — see DESIGN §2.6 and `src/jbeam/math/propTransform.ts`. Key facts: in-place props keep their modelled pose; relocated props (`baseTranslation`) use `M = F·Rx(−90)·Rx(−bx)·Rz(−bz)·Ry(−by)`; `baseRotationGlobal = Ry(y)·Rz(−z)·Rx(x)`; lights shine along local +Y.
- **Wheels**: `pressureWheels`/`hubWheels` sections generate nodes at load time; tyre flexbodies bind to those generated groups.
- **Triangles** (collision + aero): `triangles` rows, and `quads` split into (1,2,3) + (3,4,1) with the same properties. Front face = (p2−p1)×(p3−p1), outward on vanilla bodies [verified: `triwinding.probe`]. Defaults when unset (`lua/vehicle/jbeam/stage2.lua`): dragCoef 100, liftCoef = dragCoef, skinDragCoef 0, stallAngle 0.58, groundModel "asphalt", triangleType NORMAL; `externalCollisionBias` in/out/oneWayIn/oneWayOut changes which side collides. The game's debug view colours front faces by type (green normal, yellow NONCOLLIDABLE, cyan pressure) and back faces magenta.
- **`.dae` vs `.cdae`**: vanilla ships both. `.cdae` = TSShape as MessagePack + zstd ([cdae.md](cdae.md)); header lists `objectNames`, so indexing doesn't need decoding. Mods ship `.dae`; the game compiles them to `<user>/temp/vehicles/...cdae` on spawn. Our DAE reader matches the compiled cdae exactly (V flipped: `v' = 1 − v`; material = `<library_materials>` `name` attribute).
- **Blender export traps** (learned the hard way on the spotlight):
  - Collada **"Apply Global Orientation" must be OFF** — it bakes an axis flip into node matrices.
  - Inverted shading *and* inverted rotation = inside-out mesh. Fix in Blender (Recalculate Normals → Outside), never with jbeam rotations.
  - Re-export overwrites hand edits to the DAE (material renames revert to `Material.00x`). Name materials in Blender.
  - In game, **mesh changes need a full vehicle respawn**; Ctrl+R is not enough. jbeam/material edits hot-reload.

## 5. Materials and textures

- `*.materials.json` anywhere under the vehicle dir or common is loaded. A mesh material symbol matches a material's `mapTo` (or name). **A material defined in another vehicle's folder, or by a part that isn't spawned, is not loaded** → white/missing. Texture *files* in common can still be referenced by absolute path.
- v1.5 PBR: `Stages[4]` with `baseColorMap/Factor`, `normalMap`, `roughnessMap/Factor`, `metallicMap/Factor`, `ambientOcclusionMap`, `opacityMap`, `emissiveMap/Factor`, `emissiveIntensityNits`. Factor-only materials (no maps) are fine.
- **`translucent: true` with `translucentBlendOp: "None"` is opaque.** 200+ vanilla materials (ETK800 body included) do this. Treating them as blended causes "meshes vanish at some angles". `translucentZWrite` matters.
- **Layered materials**: `activeLayers ≥ 2` → stage 1 over stage 0 by alpha × opacity. `<map>UseUV: 1` selects UV set 2, **per map**. Police liveries are done this way. Their mask (stage-1 `opacityMap`, e.g. `etk800_main_c`) has no `opacityMapUseUV`, so it is read with the mesh's normal UV (set 1), while the livery colour/metallic/roughness use the skin UV (set 2). The mask therefore can't be overlaid on the skin image directly; it has to be baked through the meshes.
- **Normal maps per stage** [read in the game's shaders, `shaders/common/material/shadergen/defaultMat.hlsl`]: each stage has `normalMap` (`normalMapStrength`, UV via `normalMapUseUV`) and a **`detailNormalMap`** added on top (`inLayer.normal.xy += detail.xy * detailNormalMapStrength`), with its own UV (`normalDetailMapUseUV`; key names from `lua/ge/extensions/editor/materialEditor.lua`) scaled by the stage's `detailScale`. Stages blend normals by the layer blend factor (`lerp(out.normal, in.normal, blend)`), so a skin stage that swaps its `normalMap` loses the body's own detail where the skin shows; extra relief belongs in `detailNormalMap` on UV 1. Plain RGB normal maps are decoded `xyz*2-1` with **y negated** (`decodeNormal` in `shadergen.h.hlsl`, the BC5 path too): green is DirectX-style. Vanilla names normal maps `*.normal.png` [assumed: the suffix makes the game read them as data; in-game check pending].
- **Skins**: a part with slotType `paint_design` or `skin_*` sets a skin; mesh material `M` becomes `M.<slot>.<skinName>` if any materials.json defines that (e.g. `etk800.skin.politi_patrol`). Modders put skin materials anywhere — discover by scanning, never by file name.
- **glowMap** (jbeam section): a light mesh uses a placeholder material slot; glowMap maps it to `off`/`on`/`on_intense` materials. The engine switches between those three only — **switching a mesh to any other material at runtime (`obj:switchMaterial`) crashed the game** [verified in-game].
- **Paint**: `instanceDiffuse` materials take colour from `.pc` `paints[]`.
- `@name` texture paths are runtime render targets (screens, plates) — no file.
- DDS formats in vanilla: BC7 (sRGB), DXT1, DXT5, BC4, BC5. three.js's `DDSLoader` can't do BC4/5/7; we have our own parser (`src/texture/`).

## 6. In-game rendering of lights (v0.39 PBL) [game ver]

- v0.39 (Jul 2026) added physically based lighting; v0.39.1 soft-clamps the old overbright `emissive: true` + huge `emissiveFactor` trick. **Use `emissiveIntensityNits`** with an SDR `emissiveFactor`. Vanilla: tail/head on 15 000 nits, on_intense 20 000, screens 1 000.
- Emissive is multiplied by camera exposure (`shaders/common/bng.hlsl` `compressEmissiveExposure`), then ACES tonemapping. At night exposure opens up, so lights bloom and saturated blues wash to white. Exposure comes from measured screen luminance and **cannot be read or reproduced from Lua**.
- Runtime dimming: `obj:setMaterialEmissiveFactor` takes a **byte** colour → only 255 steps between off and the baked nits. Safe lever: change the glow trigger's `scaleEmissiveMaterialOnMax` and let stock `lua/vehicle/material.lua` apply it. Day/night proxy: sun elevation (`core_celestial`) via `obj:queueGameEngineLua`.
- The viewer is deliberately **unlit**: it shows base colour etc., not in-game brightness. The opt-in **Lit (preview)** layer adds studio reflections to judge metallic/roughness/clear coat; it is not the game's lighting.
- Skin data maps in the mod (`metallic.png`, `rough.png`) store values in the **red channel only** (G = B = 0) [verified by sampling]; the game reads `.r` of data maps. The colour map is fully opaque RGBA; the skin's opacity mask comes from the vehicle's `<vehicle>_main_c` map. Vanilla zips ship skin UV templates (`etk800_skin_UVs.png`, `etk800_skin_UVs_sedan.png`).
- Clear coat lives per stage: `clearCoatFactor` + `clearCoatRoughnessFactor` (+ optional `clearCoatMap`). Police skins in the mod put it on the skin stage (1, 0.33).

## 7. Vehicle Lua and input (from the mod)

- Vehicle controllers live in `lua/vehicle/controller/<name>.lua` and are attached by a jbeam `controller` section. The vehicle VM and the game-engine (GE) VM are separate; bridge with `obj:queueGameEngineLua(...)`.
- `input_actions*.json` and `inputmaps/` are **per vehicle only**. Shared actions: `vehicles/common/**/*.interaction.json` (all vehicles), or globally `lua/ge/extensions/core/input/actions/<mod>.json` with `"ctx":"vlua"` and a guard `if controller.getController('x') then ... end`.
- The mod's pieces: `politi_sirencontroller.lua` (lightbar/siren patterns), `politi_spotlight.lua` (camera-driven roof spotlight via prop rotation), `politi_lightbrightness.lua` (experimental dimming), `lua/ge/extensions/core/input/actions/danish_police.json` (global siren key). Spotlight meshes/materials in `vehicles/common/politi/`.
- A separate mod ("prop hijacker", `intelligent_lights_live/.../controller/test.lua`) rotates props at runtime via `obj:propUpdate`; it only *adds* to the jbeam rest pose.

## 8. Viewer engineering lessons

- **Architecture:** extension host does all BeamNG logic (VFS, index, resolve, meshes, materials); the webview only renders (three.js 0.187, one unlit `ShaderMaterial` with a layer uniform). Protocol in `src/protocol/messages.ts`.
- **Webview rendering traps fixed so far:** forcing alpha = 1 for opaque materials (otherwise VS Code's transparent canvas shows through); dynamic near/far planes; polygon offset for decals; double-sided everything (cheap when unlit, hides winding errors).
- **Live updates:** re-resolving the whole patrol ETK800 takes ~200-250 ms (slots ~100, assemble ~100); re-indexing a namespace with a warm skim cache ~3 ms. Full reloads are slow because of mesh + texture round trips, so jbeam-only changes skip them (`vehicle/update`).
- **Tests are the safety net** (user asked for them after a crash):
  - `npm test` with `BEAMNG_GAME_PATH` + `BEAMNG_MOD_PATH` set runs real-data integration tests; without them they skip.
  - `test/e2e/*` drive the real webview bundle in installed Chrome/Edge via `playwright-core` — wait on frames/replies, never sleep.
  - Clicking at computed screen positions: OrbitControls damping keeps moving the camera after an earlier orbit drag; the `focus()` test hook flushes that momentum first, or clicks miss under load. `postMessage` into the page is async: wait a frame before reading state.
  - `npm run test:vscode` runs the extension in a downloaded real VS Code (`@vscode/test-electron`).
  - `*.probe.test.ts` (`BEAMNG_PROBES=1`) are fitting experiments against vanilla data — how unknown engine conventions were discovered. Keep them; rerun after game updates.
  - Tests run with `--throw-deprecation`: the user wants zero deprecation warnings.
- **Crash triage:** VS Code logs at `%APPDATA%/Code/logs/<latest>/` (`main.log`, `window*/exthost/`).
- **Tooling traps (Windows):** PowerShell eats backticks and `$` in replacement strings and turns `` `n `` into newlines — prefer the Edit tool or a Python heredoc for code edits. Python run from a Bash-tool heredoc also mangled escapes: a backslash-n in a Python string became a real newline and backslash-r a raw CR in the patched file. For code with escapes, write the patch script to a file first (scratchpad), or use the Edit tool. Node is 20.4. Git warns about CRLF→LF; harmless.

## 9. How to find out something new

1. **grep the game Lua** (`<game>/lua/common/jbeam/`, `lua/vehicle/`) — it is the loader. Port behaviour, quirks included, and cite file:line in DESIGN.md.
2. **grep the shaders** for rendering questions.
3. If it's in C++: **fit against vanilla data**. Write a probe that tries every plausible convention (Euler order, signs, frame construction) against many vanilla instances and keep the one that reproduces them all (how the prop and light orientations were found).
4. Read the official docs, but trust the code over them.
5. Ask the user to check in game when nothing else can decide it, with exact steps.

## 10. Open questions

- Prop rest pose when `baseTranslation` is absent but `baseRotation` is non-zero — only checked on ~10 vanilla props.
- Flexbody `rot` direction on mirrored parts [assumed].
- Which file wins when two shape files define the same object name.
- Mod zip vs unpacked-mod priority order in the game's VFS.
- `$>>` component redirects (unsupported).
- See `status.md` → Known gaps, and `ideas.md` for planned features.
