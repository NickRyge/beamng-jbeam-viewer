# Skin editor spec (draft)

_Status: agreed 2026-11-29. S1 built. S2a built (shapes, select/move, layers list, undo); S2b built (resize/rotate/scale handles, point edit, placement panel); S2c built (groups: group/ungroup, nest, drag to reorder, fold, group opacity, click selects the group, double-click goes inside); S3 built (image layers: place, resize with proportions, rotate, own colours or tint, data maps from the fill, copied into `<name>/images/` on save); S4a built (patterns: built-in or picture tiles mixing fill and pattern material, anchored at the image corner; the police film reproduced numerically); S4b built (fades: opacity stops along a line on any layer or group, handles on the skin; the tick-row fade reproduced numerically); S4c built (repeat: count and step on any layer or group, spacing handle, a fade covers the row). S4 done. S5 built (select and drag layers on the car, material presets incl. the measured police ones); S6 next._

## Goal
Make full-body skins for BeamNG vehicles in a **simplified Photoshop**, inside the viewer:
- **Draw on the flat skin image** (the skin UV, UV set 2). That is the main workspace.
- **See it on the car instantly**, unlit or lit, while dragging.
- **Small adjustments on the car**: select a shape by clicking the car, drag or nudge it along the body. No drawing on the car.
- **Shapes, images and groups**, not brushes. No paint-tool zoo.
- **Start from a blank skin.** (PSD import is out of scope for now.)
- **Target:** rebuild the user's finished police skins 1:1, then export the same three PNGs the mod uses today.
- **AI help** through the same operations (CLI/MCP), so an agent can lay out or adjust a skin and the user checks it on the car.

## 1. What a finished skin contains (measured on `etk800/politi/skin`)
Three maps, all **8192×4096**, all on the skin UV:
| | Background | Navy blocks, POLITI, ticks | Yellow panels |
|---|---|---|---|
| Colour (`politi_patrol.png`, RGBA, fully opaque) | `#E8EEF0` | `#000714` | `#FFFF06` with a fine texture |
| Metallic (`metallic.png`, **red channel only**) | 21 | 21 | 137 + the same texture (up to 250) |
| Roughness (`rough.png`, **red channel only**) | 21 | 122 | 137 + the same texture |

Elements: solid parallelograms; yellow panels with a **reflective-film texture that varies colour, metallic and roughness together**; **POLITI logo images** (PNGs from the web), rotated per area; **rows of slanted ticks** that **fade** into the background; small dark quadrilaterals. The two sides of the car differ (drawn by hand).

The skin material (`etk800.skin.politi_patrol`) puts these three maps on stage 1 with `*UseUV: 1`, over the stock paint, masked by `etk800_main_c` (where a skin may appear), with clear coat 1 / 0.33.

## 2. Document model (one JSON file per skin project)
```
SkinProject
  vehicle, skinMaterial (e.g. etk800.skin.politi_patrol), canvas size (default = the vehicle's skin UV aspect, e.g. 2:1)
  background: Material
  layers: Layer[]            (top of the list = drawn last)
  guides?: Guide[]           (lines to line things up; saved and undone, never exported)
Guide  { id, at: UV point, angle (radians, clockwise in pixels; 0 = horizontal, π/2 = vertical) }
Layer  = Group | Shape | Image | Text
Group  { name, visible, locked, opacity, children: Layer[], clip?: { parts: mesh names, faces?: { mesh name: [u, v, ...] }, steps?: { mesh name: [{lasso | tris: [u, v, ...], cut?}] } } }   (a mesh subpart: faces = the brushed triangles' skin-UV centroids; steps = lasso areas / later brush strokes, in order, added or cut)
Shape  { kind: rect | ellipse | polygon | path | line, points/rect in UV (0..1), rotation,
         material: Material, opacity, fade?: Gradient, repeat?: Repeat }
Image  { file (copied into the project), placement (UV rect + rotation), material overrides, opacity }
Text   { text (lines), font {family, style} of the computer's fonts, size (of the image height), tracking, leading,
         scaleX, align, box (UV, kept in step with the text by the editor), rotation, flip, outline?, material }
Material { color: #rgb, metallic: 0..1, roughness: 0..1, pattern?: Pattern, relief?: { source: shape|pattern|tile, height: -1..1, edge: px, tile? } }   (relief: raised / sunk, exported as <name>_normal.normal.png for the skin stage's detailNormalMap on UV 1)
Pattern  { image (greyscale, tiled), scale, rotation, amount per channel (colour, metallic, roughness) }
Gradient { from, to (UV points), stops: opacity 0..1 }      e.g. the fading tick rows
Repeat   { count, offset (UV), along a line }                e.g. one tick drawn once, repeated 30 times
```
- Coordinates are in **UV space** (0..1), so a project exports at any size without re-drawing.
- Every element writes **all three maps at once** from its material. An image layer's alpha is its coverage; its metallic/roughness come from the layer's material.
- **Where projects live: the user picks** (save/open dialogs); the default is `<mod>/skins/<name>.skin.json`, with copied images and exports in `<mod>/skins/<name>/`.
- **Saving (user, 2026-12-06):** once a project has a file it **autosaves** 1.5 s after the last change (never while a drag, a slider or a colour pick is still going, or while typing a text; at once when the panel is hidden). New / Open on a saved project save it instead of asking to discard. **Export and Render PNGs always save first.** Each save also writes the newest **30 undo and redo steps** to `<name>/history.json` (document snapshots), and Open reads them back, so undo goes on after closing VS Code or a crash; a bad or foreign step ends the list there, a broken file is just no history. Project and history are written through a temporary file renamed over the old one, so a crash mid-write leaves the last good file.

## 3. Workspace
- **A third mode on the switch: Render | JBeam | Skin** (user, 2026-11-29). In Skin mode the car is on the left and the flat canvas on its right (swapped at the user's request, 2026-11-29), with the tool rail between them and the layers dock on the far right; both views start the same size and every divider drags (usability pass, 2026-12-02).
- **Configs without a skin** use a skin material the vehicle offers (a "template", first `<material>.skin.<name>` on the skin UV) for the layout, mask and painting while in Skin mode (2026-11-29).
- **Reference image:** the vehicle's current skin colour map, faded under the canvas, to rebuild an existing skin 1:1.
- **Flat canvas** (main): the skin image with pan/zoom, the **UV layout** underneath as a guide (drawn from the meshes' UV set 2; the devs' `<vehicle>_skin_UVs.png` as an alternative), the **skin mask** (where a skin may appear) greyed outside. The mask is baked through the meshes: each skin-material triangle is drawn at its skin-UV position and samples the mask with the UV set the material names (usually the mesh's normal UV), so unused areas of the image are greyed too.
- **View channel:** colour / metallic / roughness / all, to check each map like the PNGs.
- **Locate (user request, 2026-11-29, built):** Ctrl+click a spot on the car or on the flat skin, and that spot blinks in both views.
- **Tools:** select/move (drag), resize and rotate handles, point editing for polygons/paths, rectangle, ellipse, polygon, line; copy / cut / paste layers (Ctrl+C/X/V, also between projects, pictures carried along); place image (Ctrl+V pastes from the clipboard, I picks a file; colour from the picture or tinted with the fill, metallic/roughness from the fill); duplicate; align/distribute; snap to grid and to other shapes.
- **Guides and snapping (user, 2026-12-06):** rulers along the top and left edges of the flat view (in export pixels, the pointer marked); drag out of the top ruler for a horizontal guide, out of the left one for a vertical guide. Click a guide to select it: drag it, turn it to any angle with its knob (Shift: 15° steps), arrows nudge it, Delete or dropping it on a ruler (or outside the view) removes it. Moved shapes snap by their **corners**: a polygon's or line's own points, a box layer's (rectangle, ellipse, text, picture) corners, edge middles and centre, turned with it (user, 2026-12-06: the bounding box of a polygon was awkward); **turning** (the rotate handle, the points box, R by the mouse) lines an edge up with a guide's direction when within 3° (user: to angle a square exactly; Shift's 15° steps win); dragged polygon/line points, resize handles, fade ends, new shapes' corners, polygon clicks and new texts snap onto a guide, onto **two guides' crossing** when both are near (8 screen px). **Alt held during a drag** places freely (Alt at the press still pans); the tool rail has **#** (rulers and guides shown; Shift+click removes all guides) and **🧲** (snapping on), both remembered. Guides are saved in the project and undone like edits; the agent reads them in get_editor_state and sets them with edit_skin. Fit leaves room for the rulers.
- **Layers panel:** tree with groups; drag to reorder/nest; visibility, lock, opacity; rename. Group with G, ungroup with Shift+G (not Ctrl+G: VS Code takes it). On the canvas a click selects the outermost group, double-click goes one level in.
- **Style of the selected layer** (usability pass, 2026-12-02): a pane under the layers list (no tabs; selecting never moves the list; its header folds it, the line above it resizes it): material (colour, metallic, roughness), pattern, fade, repeat (each with an on/off switch), opacity, exact position/size/rotation. Effects are listed under each layer; Background is the bottom row; right-click a row for its menu without opening it. **Copy / paste / clear the style** (U3): buttons in the pane header, Ctrl+Alt+C / Ctrl+Alt+V, the row menu; the fade lands at the same place across the target, onto a group the fill goes to its layers. **Flip** the selection left/right or upside down in place (Shift+H / Shift+V, the tool rail, Placement, the row menu); pictures carry a `flip` flag.
- **Material presets:** save a material (e.g. "reflective yellow") and reuse it.
- **Undo/redo** for every operation.
- **On the car:** the car view (unlit or lit) updates live from the canvas (rasterized in the webview, no round trip). Click the car to select the element under the pointer; drag it along the surface or nudge with arrow keys.
- **Symmetry (later, off by default):** "mirror this element to the other side of the car", through the 3D model, because the two sides are separate areas on the skin UV.

## 4. Export
- **Mirror to the other side of the car** (item 6): through the 3D model, since UV maps are rarely symmetrical (skin spot → car → across the middle → partner part → skin spot); right-click a layer or Shift+M; linked copies, pictures read forwards, a seam warning, part pairs by name then shape (see status.md).
- **Live quality** (U4): the live preview draws at low 1024 / medium 2048 / high 4096 / native (export) width, picked in the top bar; exports are never affected.
- **PNG** now: colour RGBA; metallic and roughness as **red channel only** (like the current files) or greyscale; size picked by the user (e.g. 2048×1024 … 8192×4096 for a 2:1 skin).
- Written into the project's folder (`<mod>/skins/<name>/`) as `<name>.png`, `<name>_metallic.png`, `<name>_roughness.png`, **never over the current skin files** (the host refuses any target a material of the vehicle uses). A project that was never saved is saved first, since the export folder sits next to it. Pointing the skin material at the new files is a separate, explicit step (with the new-skin scaffolding).
- **DDS** later (the format and compression the game ships), same picker.
- Creating a brand-new skin's jbeam part + materials.json entry + config hookup is a later step ("new skin" button).

## 5. AI / agent functions (CLI + MCP)
The editor's operations are host functions on the JSON document, so the UI, a CLI and an MCP server share them:
- **Read:** list layers; get an element; list the vehicle's **named regions** on the skin UV (per mesh / panel, e.g. front-left door, bonnet, from flexbody meshes and their UV-2 bounds) so an agent can say "put the POLITI logo on both front doors".
- **Write:** add/edit/delete/reorder elements and groups; set materials; place an image in a region (fit, centre, rotate to the panel's direction); apply a preset.
- **Look:** render the flat canvas and the car (camera presets: left, right, front, rear, top; unlit or lit) to PNG, so an agent can check its own work before the user does.
- **Export** as above.
- **Guide (user, 2026-12-06):** the MCP server delivers a guide for the agent on how to make a car skin (the three maps, UV sheet and mask, layers/groups/clips, materials, how to check its work with renders).
- **Organise (user, 2026-12-06):** the agent can regroup, reorder and rename layers and groups sensibly; it learns what each layer is partly from the renders and partly from **the meshes the layer lies over** (a read function per layer).
The user confirms in the viewer; nothing is exported without asking.

## 6. Steps
| | Step | Done when |
|---|---|---|
| S1 | Skin workspace: open a vehicle's skin, flat canvas with UV layout + mask, background material, live colour/metallic/roughness on the car (lit), export PNG | A blank skin with one colour exports and shows on the car |
| S2 | Shapes (rect/ellipse/polygon/line), select/move/resize/rotate/point edit, layers + groups, undo/redo | The navy and yellow blocks can be rebuilt |
| S3 | Image layers (place, scale, rotate), material per image | The POLITI logos can be placed |
| S4 | Patterns, fades (gradients), repeat | The reflective yellow and the tick rows match the original |
| S5 | On-car selection and dragging; material presets | Small adjustments on the car work |
| S6 | Agent functions (CLI/MCP) + named regions + render-to-PNG. S6a render to PNG built (2026-12-06); S6c agent functions over a local MCP server talking to the open editor built (2026-12-06, [agent-mcp.md](agent-mcp.md)); named regions are the car's parts (list_parts: each skin mesh's UV bounds, centre, partner; layer_parts: the parts a layer lies over), no separate region editor; S6d acceptance | An agent can lay out a skin the user checks |
| Text | Text layers in any font of the computer (user, 2026-12-06, before S6): T tool, typing on the skin, Text section with a font picker that tries fonts live | "POLITI" and "112" can be set in the police skin's fonts |
| later | Symmetry, DDS export, "new skin" scaffolding, PSD import | |

**Acceptance for the target:** rebuild `etk800.skin.politi_patrol` and compare the exported maps with the originals at a few sample points (as in §1).

## Decisions
- Text layers (user, 2026-12-06, from the local mock `Documents/skin-editor-mockups/text-layers.html`): like Photoshop, **any font installed on the computer**. The host scans the system and user font folders and reads each file's name/OS-2/fvar tables (every style of a family, each named instance of a variable font, each font of a .ttc); the webview loads the exact face from its bytes when used (no faked bold). Corner handles change the size (the mock's first option); side handles the width. A font the computer lacks is drawn in Arial in the saved box, with a warning; the project keeps the name.
- Project location: user-selectable, default `<mod>/skins/` (2026-11-29).
- A third mode next to Render | JBeam (2026-11-29).
- Data maps export **red only** by default (what the police skin's files are); grey is the alternative (S1b, 2026-11-29).
