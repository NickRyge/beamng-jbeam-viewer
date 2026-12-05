# Status

_Last updated: 2026-12-05_

## Milestones
| | Milestone | State |
|---|---|---|
| M0 | Skeleton: extension, build, webview, settings, VFS + vehicle picker | ✅ done |
| M1 | SJSON parser with source maps, part index + disk cache, Problems integration | ✅ done |
| M2 | .pc → slot tree → variables → unify → nodes/beams wireframe, part tree, click-to-source | ✅ done |
| M3 | Flexbodies (.cdae) + materials + textures (DDS incl. BC7), unlit | ✅ done |
| M4 | Props, light markers + cones, per-PBR-layer views, UV checker, jbeam skins | ✅ done |
| M5 | Live reload, direct DAE loading, paint picker, Problems filters, vehicle-type filter | ✅ done (awaiting user's check) |
| E1 | Editor step 1 ([editor-spec.md](editor-spec.md)): edit mode, focus from the text cursor, decluttered tiers, attachments | ✅ done (awaiting user's check) |
| E2 | Move gizmo on the selected node, written back into the jbeam text (unsaved, undoable) | ✅ done (awaiting user's check) |
| T | Collision / aero triangles (triangles + quads): toggle, JBeam-mode tiers, details card | ✅ preliminary (awaiting user's check) |
| E3 | Multi-select, rotate/scale a group, pivots, mirror X | ✅ done (awaiting user's check) |
| E4 | Snapping to mesh vertices/edges/faces | deferred (user, 2026-11-28) |
| E5–E6 | Creating nodes/beams, CLI/MCP for agents | planned |
| TX | Skin editor ([texture-editor-spec.md](texture-editor-spec.md)) | S1 done (user checked); S2a done (shapes, select/move, layers list, undo); S2b done (handles, point edit, placement panel); S2c done (groups); S3 done (image layers); S4 done (patterns, fades, repeat); S5 done (on-car selection and drag, material presets); **usability pass (U) in progress**: U1 done (layout), U2 done (style pane under the layers list), U3 done (copy / paste style, flip), U4 done (live quality), item 6 mirror across the car: M1 done (mirror through the car), M2 done (linked mirrors), M3 done (over-the-edge warning), M4 done (part pairs table); item 5 next; then S6 |

## What works now
**Viewer**
- The whole car renders as textured, unlit flexbody and prop meshes on top of the node/beam wireframe.
- **Toolbar:**
  - **Layer** dropdown: Full / Base colour / Normal / Roughness / Metallic / AO / Opacity / Emissive / UV checker.
    - Each layer's maps load only when picked.
    - Hatching means no map; the material's factor is shown.
    - Data layers show raw values. The HUD explains the current layer.
  - Flexbodies / Props / Lights / Cones / Nodes / Beams / Colour by part / Unbound.
- **Hover a mesh:** shows its material and the map shown in the current layer.
- **Shift+click:** opens the material definition in materials.json.
- **Paint picker:** toolbar colour picker recolours materials that take the vehicle paint (instanceDiffuse / colour palette); Reset returns to the .pc paint. Live reloads keep an override; a new vehicle resets it.
- **Direct .dae loading:** loose mod .dae files are read directly (no game spawn needed); the game's 	emp/ cdae is only a fallback. Verified identical to the compiled .cdae on vanilla etk800 and all 69 police-mod objects.
- **Live reload:** saving a .jbeam, .pc, *materials.json, .dae/.cdae or texture (or the game recompiling a mesh into 	emp/) reloads affected viewers (own vehicle dir, common, or own .pc). Camera, layer, hidden slots and selection are kept; the HUD says what changed. New/deleted files remount the sources.
- **Skins:** `paint_design` / `skin_*` parts pick `M.skin.<name>` / `M.<skinType>.<name>` materials from any materials.json (e.g. the police livery). Layered materials (stage 1 on UV set 2, masked by an opacity map) are composited.
- **Light cones:** spotlights point along local +Y of their rest rotation (verified on 220 vanilla lights).
- Clicking a mesh selects its part (yellow wire overlay) and opens its `flexbodies` row in the jbeam. Hover shows the mesh name.
- Part-tree visibility checkboxes hide meshes too.

**M3 pipeline (patrol ETK800, measured)**
- 180 flexbodies → 163 unique meshes (78k verts, 85k tris). The mesh index takes ~0.35 s cold and is then cached. Meshes decode and extract in ~0.3 s.
- Materials come from `*.materials.json` (v1.5 + legacy keys). glowMap light slots resolve to their `off` material. `.png` references resolve to the shipped `.dds`.
- Textures stream on demand: only baseColor + opacity for now. They upload to the GPU still compressed (BC7 sRGB, BC5, BC4, DXT), capped at 2048 px.
- The webview logs its compressed-texture support to the output channel.
- Mod meshes: the police mod's `.dae` files load through the game's compiled cache (`<userFolder>/temp/vehicles/**.cdae`), with a warning if the cache is older than the `.dae`.

**User feedback round 1 (fixed)**
- *Parts popping in/out while orbiting:* the depth range was far too wide (near = size/1000, far = size×100), so coplanar parts z-fought. Near/far now follow the camera distance every frame, and `decal`-tagged materials get a polygon offset.
- *Tires missing:* tire flexbodies bind to nodes that `pressureWheels` generates at load. Their groups are now recognised, so the 4 tires draw.
- *No props:* props are implemented. Patrol ETK800: 25 prop meshes (steering wheel, needles, pedals, shifter, sun visors, police spotlight parts) and 33 light props as coloured markers. New toolbar toggles: Flexbodies / Props / Lights.

**User feedback round 2: "crashes on load" (2026-11-27)**
- Cause: the **extension host** aborted (exit code 134) ~1 s after the test window started, before any extension log was written (`%APPDATA%/Code/logs/.../main.log`).
  - At the same time, the user's VS Code install was mid-update: the updater lock was held ("Code is currently being updated"), and the installed Code.exe refused to start.
  - The same build passes in a clean VS Code (`npm run test:vscode`) and in the browser e2e tests. So the crash is environmental.
  - Fix for the user: close all VS Code windows so the update completes, then F5.
- Added test layers so crashes surface in tests, not in the user's window (see getting-started.md "Tests"):
  - Browser e2e of the real webview bundle: fixture data always, real vehicles with textures when env-gated.
  - A VS Code integration test that activates the extension, runs the sidebar + background indexing, and opens the patrol ETK800 and the vivace.
  - The webview now reports its own uncaught errors to the output channel and the HUD.
- Refactor: the host pipeline moved to `scene/runVehicleView.ts` and the page HTML to `viewer/html.ts` (both vscode-free and testable).

**User feedback round 3 (2026-11-27)**
- *Meshes randomly see-through:*
  - Cause: opaque materials wrote the texture's alpha to the framebuffer. BeamNG packs non-opacity data in the base-colour alpha, and three.js always creates the WebGL context with alpha, so the page showed through.
  - Fix: opaque materials force alpha = 1.
  - Regression test: the fixture e2e samples the rendered alpha on a 19×19 grid over a mesh whose texture alpha is 0. It fails without the fix.
- *Prop orientation (spotlight; "inverted Z on export"):* relocated props are now oriented by the ref frame + baseRotation (formula derived from and checked against vanilla data; see DESIGN §2.6). Close-up screenshots in `test-output/etk800-spotlight-*.png`.
- *"Missing" mesh:* all of the mod's meshes resolve and have geometry (`test/integration/modmesh.probe.test.ts`). The spotlight's lamp parts were inside the roof because of the orientation bug above. If another mesh is still missing, ask the user which one.
- Fixture e2e made deterministic (awaits texture replies and rendered frames instead of a fixed sleep).

**User feedback round 4 (2026-11-27)**
- *Meshes partly vanishing at certain angles ("like bad culling"):*
  - Cause: BeamNG flags 200+ opaque materials `translucent: true` with `translucentBlendOp: "None"`, including the ETK800 body and light housings. These were drawn as blended without depth writes, so three.js's centre-sorted transparent pass let meshes behind paint over meshes in front, depending on the view.
  - Now only real blending counts as transparent, and `translucentZWrite` is honoured.
  - Tests: `test/material.test.ts` (flag rules); the fixture e2e asserts the render flags per material.
- *Spotlight angled weirdly:* the prop hijacker (`intelligent_lights_live/.../controller/test.lua` → `obj:propUpdate`) only adds rotation on top of the jbeam pose (0 at rest), so the rest pose was our bug. The relocated-prop formula is corrected (DESIGN §2.6) and the stand is now upright (`test-output/etk800-spotlight-*.png`).

## Known gaps / notes
- Generated wheel/tire *nodes* are not built (pressureWheels geometry), only their flexbodies.
- `baseRotationGlobal` orientation is an assumption (no vanilla ground truth yet).
- Vanilla mesh `etkc_engbaycrap` (an ETK800 part) is not found in the etk800/common shapes; it is reported as an error.
- All meshes are drawn double-sided (cheap without lighting, avoids winding issues).
- The direction of non-trivial flexbody `rot` is assumed (DESIGN §2.7); check it on mirrored parts.
- Paint: `instanceDiffuse` materials multiply by `.pc` paint 0 (override with the toolbar paint picker). Paint channels 2–3 are not used yet.
- `$>>` component redirects are unsupported.

## Findings in danish_police_live
- `vehicles/vivace/vivace_politi_skins copy.jbeam` duplicates `vivace_skin_politi_patrol` and `vivace_skin_politi_dog`. Which one the game uses is unpredictable.

## M5 (2026-11-28)
- **Live reload:** saving a `.jbeam`, `.pc`, `materials.json`, mesh or texture in the workspace (or a new game-cache `.cdae`) reloads open viewers that use it. Camera, hidden parts and selection are kept; the HUD shows "Files changed: …".
- **Direct DAE:** loose mod `.dae` files are read directly (identical to the game's cdae on vanilla etk800 and all mod objects); the `temp/` cache is only a fallback.
- **Paint picker:** toolbar colour overrides `.pc` paint 0 on paint-taking materials; ↺ resets.
- **Problems tab:** Errors / Warnings / "Only my mod" filters with counts, grouped by file. Each diagnostic carries `origin` (`game` = game install, `mod` = anything else).
- **Vehicle list:** only `info.json` Types in `beamngViewer.vehicleTypes` (default Car, Truck, Heavy Machinery) are listed; vehicles your workspace touches and vehicles without a Type are always listed. A "… N other vehicles hidden" row opens the setting. Vanilla: 41 listed, 84 hidden.

## Editor E1 (2026-11-28)
- A **Render | JBeam** switch (top left) changes mode. In JBeam mode the side panel and toolbar collapse into an edit bar. A part selected in Render becomes the focus.
- The **part under the jbeam text cursor** is the focus. Everything else is an x-ray ghost (Rest slider); the focus part's meshes are see-through (Part slider). Its nodes (orange) and beams (blue) draw on top, labelled.
- **Rows on the cursor line** (nodes, beams, flexbodies, props) are yellow: big node, thick beam, mesh outline.
- **Attachments:** nodes of other parts tied by beams (either part's) or props are magenta and labelled; the HUD lists them per part. Nodes reached only through the focus flexbodies' groups are faint dots, summarised in one HUD line.
- **Pin** keeps the focus while you work elsewhere; **Frame** / **F** points the camera at the part; **Other wire** shows other parts' nodes/beams dimmed; **Labels** toggles names.
- When nothing can be focused the HUD says why: not inside a part, part not used by this config, shadowed definition, file not in this vehicle.
- **Nothing focused:** a part overview (filterable slot tree with node/mesh counts) opens, and the ghost car is clickable; either focuses that part and shows its definition in the editor. **Parts** reopens the overview at any time; opening a jbeam from the file tree works too.
- **Clicks in JBeam mode never jump to another file** (user feedback 2026-11-28):
  - own node: selected (white ring, position in the HUD); its row is shown in the part's own editor without taking focus from the viewer. The gizmo will attach here (E2).
  - node of another part: a card says where it is defined and how your part reaches it (your beams, other parts' beams, props, mesh groups). That part glows magenta and the beams to the node turn thick magenta. "Open definition" / "Edit <part>" are buttons.
  - beam: details card with length and the resolved row properties (beamSpring, beamDamp, beamType … after scope modifiers and vehicle options; unset values are game defaults).
  - Esc closes the card.
- **Back / forward:** mouse buttons 4/5 (or Alt+←/→) step through where you clicked: focused part, selection, open card and camera. Stepping back into another part asks the host to refocus it first. The history is cleared when the vehicle reloads.
- Finding on the patrol ETK800: `etk800_politi_spotlight` has 6 nodes and **no beams of its own**; it is held by other parts' beams to 8 roof/windshield nodes, and its mesh binds to the whole `etk800_body` group.
- Known limits: triangles are not shown yet.

## Live structure updates (2026-11-28)
- **Typing in a .jbeam updates the viewer without saving.** Open, edited .jbeam documents are layered above every other source (`OverlaySource`), so the loader reads the editor text. ~0.4 s from keystroke to screen on the patrol ETK800 (150 ms debounce + ~180 ms re-resolve), measured inside VS Code.
- Only nodes, beams, flexbody/prop placement, the slot tree and diagnostics are re-sent (`vehicle/update`); meshes, materials and textures stay in the webview, and camera, mode, focus and selection stay (selection follows the node id).
- **Saving a .jbeam** takes the same fast path (it used to reload every mesh and texture). Anything else (.pc, materials, meshes, textures, new/deleted files) still does the full reload, as does a jbeam change that needs a mesh or material the viewer doesn't have yet.
- **Syntax errors while typing:** the game would drop the whole file, so the viewer keeps the last good version and the HUD shows `⚠ file:line: message`. Problems update live too.
- Closing an edited file without saving shows the disk version again. Edit-mode cursor positions now match the unsaved text.

## Editor E2: move gizmo (2026-11-28)
- Selecting an own node in JBeam mode attaches a **move gizmo** (three.js TransformControls) in BeamNG axes: red X, green Y, blue Z (up). The wire follows the drag live.
- **On release** the host writes the new coordinates into the part's jbeam row **in the editor buffer** (one edit, unsaved, Ctrl+Z undoes), and the live update redraws from the text. The edited file is shown if it wasn't visible.
- The drag is sent as a **delta** and applied to the numbers currently in the text, so a drag right after typing (before the update lands) still lands right. Found by the VS Code test.
- **Slot transforms are inverted:** the written numbers are solved against the real forward transform (nodeRotate / nodeOffset mirrored by X side / nodeMove, row-level or inherited). Verified on the spotlight's rows with row-level nodeOffset.
- Only the three number cells change; formatting, comments and other cells stay. Numbers get up to 4 decimals, no trailing zeros.
- **Snap** (edit bar): off / 1 mm (default) / 5 mm / 1 cm / 5 cm on the final position.
- **Locked nodes** (🔒 on the label, no gizmo, reason in the HUD): file inside a game zip, `$variables`/expressions in the position, row not in the part text (e.g. from a component). A refused move snaps the node back and the HUD says why.
- Nodes win over the gizmo: pressing on another node selects it even when an arrow covers it.

## Triangles (2026-11-28, preliminary)
- `triangles` and `quads` are assembled like the game: a quad becomes (id1,id2,id3) + (id3,id4,id1) with the same properties (`nodeBeam.processQuads`). Missing nodes are warned about; degenerate triangles are errors (the game logs them).
- **Triangles** checkbox (toolbar and edit bar, one setting, off by default). Drawn like the game's triangle debug view: front face green (normal), yellow (NONCOLLIDABLE), cyan (pressure group); back face magenta. Front = (B−A)×(C−A), verified outward on vanilla bodies (75.6 % of 1,854 body triangles over 8 cars; `triwinding.probe`).
- JBeam mode: the focus part's triangles on top, others dimmed with Other wire; triangles on the cursor line get a yellow outline. Triangle corners count as attachments ("triangle").
- Click a triangle: card with area, whether it is half of a quad, the row's properties, and the physics values the game fills in (dragCoef 100, liftCoef = dragCoef, skinDragCoef 0, stallAngle 0.58, groundModel asphalt, NORMAL; `jbeam/stage2.lua`). Render mode reveals the row.
- Preliminary: no editing of triangles yet; pressure-group detection is "has a pressureGroup" (the game also needs pressure/pressurePSI).

## Editor E3: groups (2026-11-28)
- **Selecting:** click a node (one), Shift+click adds/removes, **Alt+drag** box-selects the part's nodes (Shift+Alt adds), **All** / Ctrl+A selects the whole part, Esc clears. Rings: white = selected, cyan = mirror partner.
- **Gizmo modes:** Move (W), Rotate (E), Scale (R) in the edit bar. The gizmo sits at the **pivot**: the selection's centre, or the node clicked last. It starts with no rotation and unit scale for every drag.
- **Snap** also gives 1° rotation and 0.01 scale steps when on.
- **Mirror X** (on by default): each selected node's partner in the same part (one l↔r swap in the name with the partner on the other side, else the node at −x within 1 mm) is reflected, transformed like the selection, and reflected back. Centre nodes have no partner; partners already selected move by themselves.
- Locked nodes in a selection stay put (HUD says how many). Each node's move is written as its own delta (the host's E2 path).
- **Axes:** vehicle X/Y/Z, or the **selection's own** (principal axes of the selected nodes, longest spread first, signs leaning to +X/+Y/+Z). Scale then stretches along the cage's own length/width.
- **Pivot: 3D cursor.** Ctrl+click a node (yours, attached, or another part's with Other wire on) or any surface (ghosted parts and triangles too) to place it; the pivot switches to it. A white cross with a red ring marks it.
- **Twin parts:** when the focus part's name has a standalone l/r letter (`etk800_door_L` ↔ `etk800_door_R`), that part's nodes are partner candidates too. The host writes both parts as **one** edit (one Ctrl+Z), and refuses the whole move if either part can't be written.

## Lit preview (2026-11-29)
- **Layer → Lit (preview)**: image-based PBR on the same composited maps as the other views (stage 0 + skin layer on UV set 2): diffuse + specular reflections of a studio room (three.js RoomEnvironment, pre-blurred per roughness), metallic, roughness, AO, emissive, and a **clear coat** lobe per stage (`clearCoatFactor`, `clearCoatRoughnessFactor`, now read from materials.json). ACES tone mapping.
- Not the game's lighting (no exposure, sun or game environment), and normal maps and the clear-coat map are not used yet. Unlit stays the default (user-approved exception, see CLAUDE.md).

## Skin editor S1a (2026-11-29)
- **Skin** is the third position of the mode switch (Render | JBeam | Skin). The car fills the left half, the flat skin image the right half (HUD over the car); the node wire is hidden.
- The skin stage (stage 1 on UV set 2) of every **skin material** on the car draws from three live canvases (colour, metallic, roughness) instead of its files while Skin mode is on; leaving puts the files back. File textures arriving meanwhile are kept, not shown.
- **Background material** (colour, metal, rough) for a blank skin; the car updates as you drag (lit by default, "Lit car" toggles).
- **Flat view guides:** the **skin UV layout** drawn from the meshes (132k edges on the patrol ETK800), the **skin mask** (darkened where the game never shows a skin; baked through every skin-material triangle with the mask's own UV set, like the game: 59 mesh parts, one mask on the patrol ETK800; areas no mesh uses are darkened too), and the vehicle's **current skin as a faded reference**. **Layout line colour** picker, **opacity** slider (default 15 %) and **Contrast** (always contrasted: each line is black over light skin, white over dark, read from the skin under it), added 2026-12-05 for white-on-white skins; the mask darkening is unchanged. **Hide mesh** (2026-12-05): stray meshes whose skin UVs cover the real panels (harmless in game) can be hidden from the skin editor: the layout lines, the mask, the mirror (linked mirrors are fitted again without them, one undo step), the on-car selection/drag/handles and Ctrl+click locate all ignore them: press Hide mesh, hover the flat skin (the mesh under the pointer outlines in yellow; where meshes overlap, the one with the smallest triangle there wins) and click, or click the mesh on the car; Esc ends. Remembered per vehicle model in the webview's local storage; **Show hidden (N)** brings them all back. The car still draws them; the skin itself is untouched. View colour / metallic / roughness. Wheel zooms around the pointer; right/middle (or Alt) drag pans; Fit.
- Verified on the patrol ETK800: the layout lines sit on the panels of the real `politi_patrol.png` (no flip or mirror); the canvas aspect follows the reference (2:1).

## Skin editor S1b: project files and export (2026-11-29)
- **Skin bar: New / Open… / Save / Save as…** The project is a `.skin.json` file (`src/skin/project.ts`); the dialogs open in `<mod>/skins/` (the workspace folder or extra mod that has `vehicles/<model>`), but you pick the place. The project takes the file's name. Unsaved changes show in the HUD, and New / Open ask before dropping them (VS Code modal). A project made for another vehicle opens with a note.
- **Export:** pick the size (1024 … 8192 wide, the height keeps the aspect; stored in the project) and the data-map format (**red only**, like the police skin's `metallic.png`/`rough.png`, or grey), then **Export PNG**. The webview draws each map at full size and encodes it as PNG; the host writes `<name>.png`, `<name>_metallic.png`, `<name>_roughness.png` into `<project dir>/<name>/`. A never-saved project is saved first.
- **Never over the current skin:** the host refuses an export whose target is a texture any of the vehicle's materials use (compared without extension, since .png and .dds resolve to each other), checks every PNG's size, and writes nothing if anything is off.
- The HUD shows the project, its path, unsaved changes and the last action's result (or why it failed).

## Skin editor on a config without a skin (2026-11-29, user report)
- *"Blank sheet, no mask"* on configs without a skin: without a `paint_design` skin the car has no skin material, so there was no layout, no mask and no skin stage to paint into.
- Now the host offers a **skin template** per mesh material: the alphabetically first `<material>.skin.<name>` the vehicle defines whose colour is on the skin UV (vanilla etk800: `etk800.skin.carabinieri`, mask `etk800_main_c`, the same as the police skin). It is sent only when no global skin is equipped.
- In Skin mode those slots draw through the template (a separate material), so the layout, the mask, locate and the live painting work as with a skin. Leaving Skin mode gives the slots their own material back. The HUD says which template is used.

## Skin editor S2a: shapes (2026-11-29)
- **Tools** (strip at the left of the flat view): **Select (V)**, **Rect (R)**, **Ellipse (E)**, **Polygon (P)**, **Line (L)**. Rect/ellipse/line: drag (Shift: square/circle); polygon: click points, then click the first point, double-click or Enter (Backspace drops the last point, Esc cancels). The shape shows on the car while you drag. After a shape the tool returns to Select with the shape selected (hold Shift to keep the tool).
- **Select:** click (Shift adds/removes), drag to move. Arrows nudge one export pixel (Shift: 10). **Del** deletes, **Ctrl+D** duplicates, Esc deselects.
- **Undo / Redo** (buttons, Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z): every edit, one step per finished drag, slider drag or colour pick; the background and export size too. 200 steps; cleared by New/Open.
- **Layers panel** (right): top layer first; show/hide, lock (can't be picked on the canvas), double-click to rename, click to select, ▲▼ raise/lower, duplicate, delete.
- **Fill:** colour, metallic, roughness and line width (export pixels) of the selection; the last fill used is also the fill for new shapes.
- Shapes are stored in UV (`layers` in the `.skin.json`, docs/texture-editor-spec.md section 2) and painted into all three maps; rotation is in image pixels. Groups are in the file format already (see-through groups blend once); their UI comes in S2c.

## Skin editor S2b: handles and placement (2026-11-29)
- **Rectangle / ellipse selected:** 8 handles resize it in its own frame (the opposite side stays; Shift on a corner keeps the proportions), and a round handle above it rotates it (Shift snaps to 15°).
- **Polygon / line selected:** a handle per point; drag to move it. **Double-click an edge** adds a point there, **double-click a point** removes it (a polygon keeps 3, a line 2). The rotate handle turns the points.
- **Several layers (or a group):** a dashed box with 4 corner handles scales them together about the opposite corner (line widths too); the rotate handle turns them about the centre.
- **Placement panel** (above Fill, when something is selected): X, Y (centre), W, H in pixels of the export size, rotation in degrees (rectangles/ellipses), and opacity (all selected layers). Several layers: X/Y move them together. One undo step per typed value / slider drag.
- Geometry is in `src/skin/transform.ts` (pure, unit-tested; the agent functions in S6 will use it too).
- **Background slider** no longer lags: the canvases hold only the layers (premultiplied) and both views blend the background in from uniforms. Measured in VS Code: 45.8 → **4.2 ms** per frame.

## Skin editor performance (2026-11-29, user report "quite laggy")
- Measured inside VS Code with a probe (`npm run test:vscode`, see getting-started.md): dragging a shape took **66.6 ms per frame** (15 fps); all JavaScript together was ~3 ms. The time went into uploading the three 2048×1024 skin canvases into both WebGL contexts every frame (GPU-backed 2D canvases are read back before upload).
- Fixes: CPU-backed canvases (`willReadFrequently`); the rasterizer redraws only the **changed rectangle** (old and new bounds of changed layers) and uploads just that (`texSubImage2D`) into both views; redraws at most once per frame.
- Now: small shape **4.2 ms** (idle speed), large shape 12.5 ms, background slider 45.8 ms, then fixed: the background is now a shader uniform in both views (the canvases hold only the layers, premultiplied), so it uploads nothing (fixture test checks the upload count).
- Found on the way: a canvas that changes size (opening a project with another aspect) kept the old image on the GPU; the textures are now recreated.

## Skin editor: locate (2026-11-29, user request)
- **Ctrl+click the car or the flat skin** in Skin mode: the same spot **blinks in both views** (a yellow ring, drawn on top so it shows through the car; blinks for 3 s, then stays). Esc or leaving Skin mode clears it.
- **Car → skin:** the skin UV is interpolated from the clicked triangle's corners; the flat view pans to it if it is off screen. Other places on the car that show the same point of the skin blink too (shared UV islands). A material that isn't a skin material says so.
- **Skin → car:** every visible skin-material triangle containing the point is found and the spot is placed on the car (all of them, merged within 5 mm). The HUD names the meshes, or says no part of the car shows that point.

## Skin editor S2c: groups (2026-11-30)
- **G** (or the **Group** button) puts the selected layers into a new group where the topmost of them was, keeping their order (also across groups); on a single selected group it does nothing (user report 2026-11-30: repeated G wrapped the group again and again); **Shift+G** / **Ungroup** puts a group's children back in its place. Not Ctrl+G: VS Code receives every key a webview sees, and Ctrl+G opens "Go to line".
- Ungrouping keeps what it can: a hidden or locked group hides/locks its children, and its opacity multiplies into theirs (exact for one child; overlapping children of a see-through group now show through each other).
- **On the canvas** a click selects the shape's outermost group; **double-click** selects one level further in; once inside, clicks pick siblings at that level (like Figma). Moving, handles, placement, fill, duplicate and delete act on the group as a whole; a layer whose group is also selected is not moved twice.
- **Layers list:** ▾/▸ folds a group (a view setting, saved but no undo step); the row shows the child count and the opacity when below 100 %. **Drag rows** to reorder or nest: the upper/lower half of a row drops above/below it, the middle of a group's row drops into it (on top), under the last row drops at the bottom. Drops that would put a group into itself are refused (no marker, no undo step). ▲▼ move within the layer's own list.
- **Group opacity** is the placement panel's opacity with a group selected; the group is drawn apart and blended once (as in S2a's rasterizer).
- Tree edits are pure functions in `src/skin/project.ts` (unit-tested), for the agent functions in S6 too.

## Skin editor S3: image layers (2026-11-30)
- **Image… (I)** asks the host for a picture (PNG, JPEG or WebP, up to 64 MB, checked by its bytes). It becomes an image layer in the middle of the flat view, a fifth of the image height tall in its own proportions, on top (or inside the selected group). The HUD says why a file was refused.
- An image is placed like a rectangle (`box` + `rotation` in the `.skin.json`): move, 8 resize handles (**corners keep the proportions; Shift frees them**, the reverse of shapes), rotate handle, placement panel (X/Y/W/H/rotation), opacity, groups, duplicate. A click hits its box.
- **Paints all three maps:** the picture's alpha is its coverage. Colour = the picture's own colours, or with **Tint with the fill colour** the fill colour through the alpha (a white logo painted navy). Metallic and roughness always come from the fill. **Reset proportions** puts the picture's aspect back (keeps the height).
- **Files:** the host keeps the picked bytes for the project (`ImageStore`, `src/skin/files.ts`; a different picture with the same name becomes `name_2.png`, the same picture twice is stored once). **Save** writes every picture the project uses to `<project dir>/<name>/images/` (Save as copies them to the new place too); **Open** reads them back. A picture not found shows "picture missing" in the Image section and draws nothing; the HUD lists it.
- Tested: unit (format, names, store write/read), e2e (place, tint, data maps, handles, missing picture, open), and in VS Code through the real dialog path (picture copied into `vs_test/images/`, reopened without missing pictures).

## Skin editor: paste a picture (2026-11-30, user request: no file picker)
- **Ctrl+V in Skin mode** places the picture on the clipboard (a browser's "Copy image", a screenshot, a file copied in Explorer) as an image layer, like Image… does. Pictures that aren't PNG/JPEG/WebP are re-encoded as PNG. A clipboard picture is stored as `pasted.png` (`pasted_2.png`, ...); a copied file keeps its name. Text on the clipboard: the HUD says to copy a picture. Pasting into a text field (renaming, placement numbers) stays a text paste.
- How it gets there: VS Code receives Ctrl+V and runs its paste command back in the webview (`execCommand('paste')`), but **only when the webview has keyboard focus**, so click the viewer first. The webview sends the bytes to the host (`skin/pasteImage`), which stores them like a picked file.
- Image… (I) still picks a file, for when the picture is on disk.

## Skin editor: copy / cut / paste layers (2026-11-30, user request)
- **Ctrl+C / Ctrl+X** put the selected layers (groups with their children) on the clipboard as JSON text (`{"beamng-skin-layers": 1, layers, images}`), with the pictures of image layers as base64. **Ctrl+V** pastes them right above the selection (else on top), with fresh ids, selected; into this or another project (UV coordinates, so another aspect keeps the relative place). Pasted pictures go to the host first, which stores them like a picked file and may rename one (`logo_2.png`) if a different picture has its name. **Ctrl+A** selects every visible, unlocked top-level layer.
- Text fields keep their own copy/paste. A picture on the clipboard still becomes an image layer.
- In VS Code the clipboard keys run VS Code's clipboard commands back in the focused webview. Copy also needs Chromium's user activation (a real key press) and a cancelled `beforecopy`, so the VS Code test covers paste through the real clipboard, and copy/cut are covered in the browser test. **Not yet checked by hand in VS Code** (user, 2026-11-30: "assume it works", check later).

## Skin editor S4a: patterns (2026-11-30)
- **Measured first** (the police skin's yellow areas, 8192×4096): the reflective film is a **10×10 px tile** anchored at the image corner; metallic = roughness exactly, swinging 137..250 with the tile; the colour moves with it from `#FFFF06` to about `#C0EF03` (R and G fall linearly as metallic rises).
- **Fill → Pattern:** a greyscale tile mixes the fill (where the tile is black) with a **pattern material** (colour, metal, rough where it is white) in all three maps. Tile size in export pixels, rotation, **Stretch to full range** (darkest..brightest of the tile -> 0..1). Patterns anchor at the image's top-left corner, so they run on seamlessly across shapes. Shown on the car live.
- **Tiles:** built-in prism film, dots, lines, noise (generated, deterministic), or a **picture**: "picture: paste (Ctrl+V)…" then Ctrl+V (Esc cancels), or "picture: file…". Picture tiles are stored with the project like image layers (`images/`), travel with copied layers, and read the red channel of a red-only data map (else brightness).
- **Crisp at export:** an enlarged tile keeps hard pixels; the shrunken working preview is smoothed.
- **Acceptance check (numerical, against the real maps):** the tile cut from `metallic.png` at (3240, 110), stretched, fill `#FFFF06` / 137, pattern `#C0EF03` / 250 reproduces the yellow interior: metallic/roughness exact for 83.5 % of pixels, within ±3 for 89 %, within ±10 for 96 % (the rest: in-between values in the original vary slightly tile to tile); colour mean error 0.6.
- A pattern in the background material and patterns on image layers are not offered (the background is a shader uniform in the views).

## Skin editor S4b: fades (2026-11-30)
- **Measured first** (the police skin's tick rows): 25 navy ticks, 35 px wide every 59.3 px, fading **continuously** across the row (opacity changes inside each tick) from 0.99 to 0.06: gentle for 21 ticks, then a steep linear tail. Six stops reproduce it within 0.017 (`0:99.5 21.4:96 41.6:88 61.8:75 82:57 100:0` over x 1354..2824); unit-tested.
- **Fade** (panel, any selected layer or group): a linear opacity mask along a line with **stops** typed as `position %:opacity %` (unreadable text is marked red and changes nothing). Turning it on fades each layer across its own bounds (15 % in from the sides). Two **orange handles** on the skin (filled = start) drag the ends; **Flip** swaps them. The fade moves, turns and scales with its layer; on a group it masks all children once.
- A faded layer (and a see-through group) is drawn on a canvas the size of its bounds, masked, then blended once; patterns stay anchored to the image corner.
- Found on the way: after clicking a checkbox or button in the panel, the keyboard shortcuts were dead until you clicked the skin. Now only text, number and list fields keep the keys for themselves.

## Skin editor S4c: repeat (2026-11-30)
- **Repeat** (panel, any selected layer or group): the layer is drawn **Count** times, each copy one **Step** (X/Y in export pixels) further on. Turning it on gives 5 copies, one and a half widths apart. A **teal handle** on the second copy sets the spacing by dragging. The step turns and scales with the layer.
- A **fade** on a repeated layer covers the whole row once (turning Fade on spans all copies), which is how the police tick rows are built: one tick, 25 copies every 59.3 px, the six-stop fade from S4b.
- Clicking any copy selects the layer; selected copies show thin dashed outlines. Copies are moved geometry, so patterns stay anchored to the image corner.
- The side panel covers the right edge of the skin: Repeat and Fade shrink to their checkbox row while off, and the panel scrolls instead of growing past its maximum height.

## Skin editor S5: on the car, material presets (2026-11-30)
- **On the car** (Skin mode, Select tool): a click on the car where a layer shows selects it (Shift adds / removes), like a click on the flat skin (groups first, see S2c). **Dragging** it moves the layer along the body: the skin UV under the pointer on the part you pressed decides where it goes (one raycast per frame against that part only); a jump bigger than 0.05 in UV (a seam in the skin layout) is ignored. The camera holds still during the drag; a drag starting off any layer turns it as before; a plain click off the layers clears the selection. Arrow keys nudge. One undo step per drag.
- **Edit on car** (skin bar toggle, user request 2026-11-30): the selection's handles (polygon/line points, resize corners, rotate, scale, fade ends, repeat spacing) show on the car where their skin UV lies, and drag there exactly like on the flat skin (Shift too). Handles facing away or covered by their own part are hidden (a ray to each handle, recomputed when the camera or the handles move); a point shown in several places on the car (shared UV islands) shows at each. All handle UVs are found in one pass over the skin triangles (`skinPointsAtMany`).
- **Material presets** (Fill → Preset): picking one fills the selection (one undo step) and new shapes. Built-ins from the measured police skin: Police navy (`#000714`, 21 / 122), Police background (`#E8EEF0`, 21 / 21), Reflective yellow (prism film). **Save** keeps the fill (with its pattern) under a name in VS Code's global state, for every project and vehicle; a picture tile travels inside the preset and is stored in the project when used (renamed if the project has another picture of that name). Saved presets can be deleted; built-ins can't.
- Found on the way: the metal / rough sliders snapped to whole percent, so 137/255 exported as 138. They now step by 0.1 %, which hits every byte level.

## Next step: usability pass (user, 2026-11-30)
"We have been storming ahead adding features… now we need to start fixing the product." Designs are picked from artifact mockups first, then built in small steps. Deterministic ("tried and true") over heuristics.
- **Design picked (user, 2026-12-02)** from the clickable mock (https://claude.ai/artifact/7nk5CESpstW1ZCRqKMiGQ2, private): **car on the left | tool rail | flat skin | layers dock**, car and skin the same size, every divider draggable. The rail between the views is kept for now (user unsure). **You draw on the flat skin**; the 3D car is a backup for checking and rough shaping. **No Layers / Style tabs:** the selected layer opens in the list with its style under it (fill, pattern, fade, repeat, opacity, placement); effects listed under each layer like Photoshop's fx lines; Background is an ordinary bottom row; groups are folders with their own style (fade, repeat, opacity, flip for the set, ungroup, clip to part). Right-click on a layer opens a menu only (it must not open the layer). The part focus / mirror mock is not decided yet.
- **U1 done (2026-12-02): layout.** Skin mode is a top bar (the Render | JBeam | Skin switch on its left end, the skin bar after it; it wraps on narrow windows and the views start below its measured height), then side by side: the car, the tool rail (icon buttons with the names in tooltips, undo/redo at the bottom), the flat skin, the layers dock (full height). Two dividers drag (car | skin, skin | dock); double-click one for the default (equal / 300 px). The car keeps its share when the dock or the window changes; no view goes under 160 px. Sizes are remembered by the webview's local storage (`skinLayout.ts`).
- **U2 done (2026-12-02): the selection's style in a pane under the layers list.** The dock is one Layers list, no tabs; under it, past a draggable line, the **style pane** (user, 2026-12-02, picked from a clickable mock of the real panel: the first version opened the style right under the selected row on every click, which pushed the list around and was "super unusable"). Selecting never moves the list; the pane shows what is selected (in the list, on the skin or on the car), with a title ("Style of Navy band in Side stripes", "Style of group …", "Style of 3 layers"), then sections **Fill** (preset, colour, metal, rough; image tint; line width only for lines), **Pattern** (on/off switch; on picks the tile used last), **Fade** and **Repeat** (on/off switches), **Opacity**, **Placement**. Section headers fold (remembered for the session). Rows show a swatch (colour, striped with a pattern; 🖼 / 📁) and an `fx` mark; a layer that is not open lists its effects under it (Pattern, Fade, Repeat × n); clicking one selects the layer and opens the pane at that section. **Background** is the bottom row; its style holds the background colour / metal / rough (moved out of the top bar). A group's style says fill paints every layer inside and fade, repeat, opacity and placement act on the group as one. Nothing selected: the pane says so. **Right-click a row: a menu only** (rename, duplicate, delete, group, ungroup, raise, lower, hide/show, lock/unlock) acting on that row, or on the selection when the row is in it, without opening it; Esc or a click elsewhere closes it. **Fold the pane** by clicking anywhere on its header; it stays folded across selections (and sessions) until opened again; dragging the line above it resizes it (double-click: default); height and fold are remembered. New shapes take the last fill used (there is no "fill for new shapes" form any more).
- **U3 done (2026-12-03): copy / paste / clear a layer's style, and flip.** As in the mock. **Style** is what the pane shows above Placement: the fill (colour, metal, rough, pattern; a picture's tint; a line's width), fade, repeat, opacity. **Copy · Paste · Clear** in the style pane header (they don't fold the pane; hidden for Background and when nothing is selected; Paste is greyed out until a style is copied, its tooltip names the source), **Ctrl+Alt+C / Ctrl+Alt+V**, and in the row menu (Copy style takes the clicked row; Paste / Clear act on the row or on the selection it is part of). Copy needs exactly one layer; paste goes onto every selected layer. The fade lands at the same place across the target's own bounds (repeated copies included), the repeat keeps its step and count, and effects the copied style doesn't have are taken off. Onto a group: the fill goes to every layer inside, the fade / repeat / opacity to the group; a group's own style has no fill, so pasting it leaves fills alone. Tint goes to pictures only, a line width to lines only. **Clear** takes off pattern, fade, repeat and sets opacity to 100 % (on a group: the group's effects and the patterns of the layers inside); colours stay. The copied style lives while the editor is open (also into another project), not on the system clipboard. **Flip H / Flip V**: **Shift+H / Shift+V**, ⇋ ⇵ on the tool rail, buttons under Placement, the row menu. The selection flips as one set across the centre of everything it draws (repeated copies included), so it stays in place; groups flip with their layers. Shapes and polygons are changed in their own numbers (box rotation turns the other way, points mirror); the fade line and the repeat direction mirror too; pattern tiles are not mirrored (they stay anchored to the image, so the film keeps running seamlessly). Pictures get a saved `flip` (mirrored left/right); a vertical flip of a picture is that plus a half turn (Placement shows Rot 180°). Every paste, clear and flip is one undo step; the status line says what happened (or "select a layer first").
- **U4 done (2026-12-03): live quality.** **Live** in the top bar (after Export) picks the size of the skin the car and the flat view show while editing: **low** 1024, **medium** 2048 (the default, what it always was), **high** 4096, **native** (the export size) wide; the height follows the export's proportions. Each option shows the size it gives for this project, e.g. `high · 4096×2048`. It never goes above the export size or the GPU's largest texture. Changing it redraws everything at the new size; it is a view setting, not an edit (no undo step, the project stays saved) and is remembered in the webview's local storage. Exports always draw at the export size. Higher sizes look sharper (fine pattern tiles, thin lines) but redraw and upload more per change and use more memory: native at 8192×4096 is three 128 MB canvases plus a GPU copy in each view.
- **Item 6, mirror across the car: design picked (user, 2026-12-03)** from the rebuilt mock (https://claude.ai/artifact/5VZhknatu19ccrDx11EKS9, private; mirror only, item 5 stays separate). A spot is mirrored **through the car**: skin spot → where it shows on the car → across the middle (vehicle x → −x) → the nearest spot on the partner part → its skin spot. The mirrored copy is **linked** to its original by default (follows it, locked; unlink in its style). Pictures and text **read forwards** on the other side by default (switch to mirrored by hand). Ellipses and pictures go **whole** (mirrored spot, size and angle, proportions kept); polygons, lines and rectangles map corner by corner. **Seams:** when the mirrored edges would run over parts that aren't the shape's own (e.g. the right doors are not next to each other on the sheet), **warn and ask**: split per part, bend anyway, or cancel. In the **right-click menu** and **Shift+M** (not M: no accidents); more places to try later. **Part pairs** without setup: by name (`_L`/`_R`, `FL`/`FR`, `RL`/`RR`, left/right, LH/RH tokens), else by shape (nearest skin part at the mirrored spot); the user fixes exceptions in a table, kept per vehicle in the editor like material presets. **Text layers** wanted (user): a later step. Steps: **M1** mirror through the car (independent copy), **M2** linked, **M3** seam warning, **M4** part pairs table.
- **M3 done (2026-12-05): over-the-edge warning, warning only** (user: the mirror stays a plain overlay; no split / bend / ask). A mirror is checked when it is made and each time it follows its original (also after open, undo, hiding a mesh): points along its outline (box edges, ellipse, polygon / line, repeated copies; a group's layers) are looked up on the skin sheet exactly (no reach). It warns when more of the mirror's outline is off the piece under its centre than the original's is off its own piece (by more than 3 % of the outline), so an original that already hangs over its edge on purpose doesn't warn. Shown as **⚠ over edge** on the row (tooltip: how much, onto which parts), in the Mirror section, and on the status line. All in `src/skin/mirrorSeam.ts` plus call sites tagged M3 in `main.ts` / `skinPanel.ts` (one commit, easy to revert). Unit tests: `test/skinMirrorSeam.test.ts`.
- **M4 done (2026-12-05): part pairs table.** **Part pairs** in the skin bar opens a table of the car's skin parts (hidden meshes left out): **Mirrors onto** (Auto = by name if the car has that part, else by shape; Any part (by shape); Itself (centre part); or any other part), **Found by** (name / shape / your fix) and **Lands on** (the parts its pieces really land on, worked out through the car; yellow when that isn't the named / chosen partner, or a piece can't be placed). Hovering a row outlines the part on the flat skin. A fix goes both ways (A↔B; the old partners go back to automatic); **All automatic** forgets the vehicle's fixes. Kept per vehicle model by VS Code (global state `beamngViewer.skinPartPairs`, like the presets; messages `skin/savePairs` / `skin/pairs`). Changing a pair fits linked mirrors again (one undo step). Logic in `src/skin/partPairs.ts`, unit tests `test/skinPartPairs.test.ts`.
- **M1 done (2026-12-03): mirror through the car.** Right-click a layer → **Mirror to other side**, or **Shift+M**: every selected layer gets a mirrored copy right above it ("<name> (mirror)", selected). **The mirror is an overlay** (user, 2026-12-03: "a simple overlay, no shape change"; the first versions mapped corner by corner and broke near part edges: polygons blew up, jumped between methods, lagged, lost the fade; the cause was sampling outside the shape, onto neighbouring pieces of the sheet, which switched it to corner by corner and extended corners through single tiny triangles). **Per piece of the skin sheet** (UV island: skin triangles joined by shared vertices), one placement onto its partner piece: up to 300 of the piece's own vertices are mirrored through the car (vehicle x → −x) onto the nearest skin of the partner part (3D grid), and a least-squares placement (UV → UV) onto the piece most of them hit is fitted, with its misfit (rms). Worked out the first time a piece is used, then kept until the car's meshes change (`MeshLayer.skinMirrorPieces`). **A layer is placed by the piece under its centre** (or the nearest piece within 5 % of the sheet): the same shape, kind and proportions, moved, turned, sized evenly (the nearest turn + even size to the piece's placement) and flipped; a picture reads forwards on the other side (an extra left/right mirror where the placement reverses it). Its fade and repeat go through the same placement; a group goes as one. While dragging, that is a few multiplications, so linked mirrors follow live without lag or jumps; past a part's edge the placement simply continues. The status line says the parts it landed on and how well the placement fits them (px). Partner part by name (`partnerNames`), else the nearest skin anywhere (shape). Refused with a reason, nothing added: no piece near the shape's centre; a piece that lands on itself unchanged (both sides share it on the skin). One undo step.
- **M2 done (2026-12-03): linked mirrors.** A new mirror is **linked** (`mirror: {of, linked}` on the layer, saved with its shape, so a project opens and exports without the car). After every edit, each linked mirror whose original (or picture setting) changed is redone through the car (`followMirrors`, same undo step), **live while dragging** the original or a slider (user, 2026-12-03: it must move at the same time, not after). It keeps its own id, name, visibility, lock and group fold (the layers inside a mirrored group keep their ids while the group has the same layers). **Locked while linked:** no handles; dragging it, arrow keys, flip, paste / clear style say "Linked: … follows …" and change nothing; the style pane shows its style greyed out. Delete, duplicate, group, hide and lock still work. **Mirror section** in the style pane: *Linked to <original>* switch (unlinked: an ordinary layer; linking again puts it back where the original says), *Picture: reads forwards / mirrored* (only with pictures in it), *Select the original*; an original shows *Select the mirror*. **Row tags:** `⇋ linked`, `⇋ own`, `⇋ mirrored` (the original), `⚠ can't follow` (with the reason, also on the status line: the original moved off the car, onto a shared spot, …; the mirror stays where it was). A mirror is not mirrored again, and a layer has one mirror (Shift+M on it selects the mirror). Deleting the original leaves the mirror as an ordinary layer; a copy or duplicate of a mirror is ordinary too. Opening a project or undo takes the saved mirrors as they are (no redo until the original changes).
- **HUD in Skin mode (user, 2026-12-02: "so annoyingly large"):** one status line (project, unsaved changes) plus warnings and notes; the details and key help are behind **Info** in the top bar.
1. **Layout:** the skin bar, tool strip and side panel overlap the views and each other; buttons are all over the place.
2. **Layer style panel** (Photoshop "blending options"): fill, pattern (turn, tile size), fade, repeat, opacity in one tidy panel of its own; **copy / paste a layer's style** onto other layers.
3. **Flip / mirror items** (horizontal / vertical) on the selection.
4. **Skin texture quality** picker for the live preview (only the skin canvases): low / medium / high / native.
5. **Draw on one part:** click a mesh, and everything placed there is clipped to that part (hidden where it sticks out).
6. **Mirror across the car:** UV maps are often not symmetrical, so no half-width flip. Through the 3D model and/or preconfigured part pairs per vehicle, with the user able to set which parts go together.
- Parked: Edit on car works but is laggy and buggy (user, 2026-11-30); revisit after the pass.
- After the pass: S6 agent functions (CLI/MCP), named regions, render to PNG. Still awaiting the user's check: E2, triangles, E3, and copy/paste of layers in VS Code by hand. E4 is deferred. Later ideas are in [ideas.md](ideas.md).
