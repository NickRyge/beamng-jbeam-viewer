# JBeam editor spec (draft)

_Status: E1 built 2026-11-28 (see status.md); E2+ not started. Decisions taken while building are marked **[built]**._

## Goal
Edit a part's jbeam **in the viewer**, next to the text editor, without losing your place:
- What the text cursor is on is highlighted on the model.
- Everything else gets out of the way: transparent meshes, minimal UI.
- The places where the part attaches to the rest of the vehicle stay visible.
- Moving nodes with a gizmo writes the numbers back into the jbeam text.

The same host operations become the CLI/MCP tools later (one engine, two front ends).

## 1. Focus: the text editor drives the viewer
- **Edit mode** is a toolbar toggle. In View mode (today's behaviour) nothing changes.
- **[built]** It is a **Render | JBeam** switch. The part selected in Render is focused on entering JBeam mode (`edit/mode` carries its partPath).
- **[built]** With nothing focused, a **part overview** (filterable slot tree) is shown and the ghost car is clickable; both send `edit/focusPart`, and the host focuses the part and reveals its definition with `preserveFocus`.
- In Edit mode, the **focus part** is the part whose span contains the text cursor in the active `.jbeam` editor. The host maps cursor offset → part with the skim spans it already has.
- The **focus row** is the table row under the cursor (a node, a beam, a flexbody, a slot), found with the SJSON source spans.
- **Pin** (📌) keeps the current focus while you work in other files.
- **[built, changed after user feedback]** Clicks in JBeam mode never open another file:
  own node → selected, its row revealed in the already-open editor with `preserveFocus`;
  node of another part → a "defined elsewhere" card (owner part, file:line, how this part reaches it), the owner's ghost tinted, the beams to it thick; opening is a button;
  beam → details card (`inspect/beam`: length + resolved row properties).
- **[built]** Mouse 4/5 and Alt+←/→ step back/forward through clicks (part, selection, card, camera).
- If the focus part isn't in the loaded config, the HUD says so ("`x` is not used by this .pc") and nothing is focused.

## 2. Visual tiers (declutter)
Four tiers, from loudest to quietest:

| Tier | What | Look |
|---|---|---|
| **Cursor** | The focus row: one node, one beam, or one flexbody | Bright highlight, node label always shown |
| **Focus** | The focus part's nodes, beams and flexbody meshes | Nodes + beams opaque and labelled; meshes at the *focus opacity* (slider, default 60%) |
| **Attachment** | Nodes outside the part that the part connects to (see §3) | Solid, distinct colour, labelled, with the owning part on hover |
| **Context** | Everything else | Meshes at the *context opacity* (slider, default 15%), desaturated; no nodes, no beams |

- Two sliders in the edit bar: focus opacity, context opacity. A "context wireframe" toggle brings back the grey nodes/beams of other parts.
- **[built]** Context meshes are an untextured x-ray ghost (stronger at silhouettes), not desaturated textures; their light markers are hidden. The focus part keeps its textures at the focus opacity. Focus, attachment and cursor wire draws on top of everything (no depth test), so it is never hidden inside the body.
- **[built]** Edit bar: Edit (exit), Pin, Frame (also key F), Part / Rest opacity, Other wire, Labels.
- Labels show only for the cursor, focus and attachment tiers, and fade with distance.
- In Edit mode the side panel (part tree, Problems) collapses and the toolbar shrinks to an **edit bar**: mode, pin, opacities, gizmo mode, snap, mirror.
- Transparent rendering: ghosted meshes draw after opaque ones without depth writes, with one uniform opacity per tier, so sort order can't cause the "vanish at some angles" bug from round 4. A depth-only pre-pass per tier is the fallback if overlapping ghosts look wrong.

## 3. Attachment points
A node is an **attachment** of the focus part when it is not defined by that part and:
1. a beam (or triangle) **in the focus part** references it, or
2. a beam **in another part** connects it to a node of the focus part, or
3. it is in a node group used by one of the focus part's flexbodies.

**[built]** Rule 3 is split out: on real cars a flexbody often binds to a whole body group (the patrol spotlight's mesh binds to `etk800_body`, 132 nodes), which flooded the view. So nodes reached *only* through flexbody groups are **mesh-bound**: small, dim, unlabelled, and summarised in one HUD line with the group names. Nodes tied by beams or props are the loud, labelled attachments, listed per part in the HUD. Props count as attachments through idRef/idX/idY.

The list is printed in the HUD: `Attached to (8 nodes, by beams/props): etk800_body_wagon: f2r f2l …`.

**Candidates** (toggle, off by default): nodes of the parent part (the part that owns the slot) within a radius of the focus part's nodes, dimmer than real attachments. These are what you'd connect to next.

## 4. Gizmo
- three.js `TransformControls`: **translate / rotate / scale**, keys W / E / R like Blender-ish tools. Space: vehicle axes or the selection's own axes.
- **Selection:** click a focus node; Shift+click to add; box select with Alt+drag; "select all part nodes". Only focus nodes are editable. Attachment and context nodes are not.
- **Pivot:** selection centre, or the 3D cursor (click any vertex/node to place it).
- **Mirror X** (on by default): a node's mirror partner (same name with l/r swapped, or the node at (−x, y, z) within 1 mm) moves mirrored.
- **Snap:** grid step (default 1 cm), to mesh vertex, edge midpoint, face centre, or another node. Hold Ctrl to toggle.
- The drag previews in the webview only; nothing is written until release.
- **[built E3]** Shift+click / Alt+drag box / All (Ctrl+A); Move/Rotate/Scale (W/E/R) about the selection centre, the last-clicked node, or the 3D cursor (Ctrl+click a node or surface); axes = vehicle or the selection's own (principal axes); Mirror X by name (l/r swap, partner on the other side) else by position, within the focus part and its l/r twin part (written together as one edit). Rotation snap 1°, scale snap 0.01. Math in `src/webview/groupEdit.ts`.
- **[built E2]** Translate only so far (W). Snap applies to the final position (edit bar: off/1 mm/5 mm/1 cm/5 cm, default 1 mm). Nodes take precedence over the gizmo's arrows when pressing. Multi-select, rotate/scale, pivots and mirror are E3.

## 5. Write-back
- **[built E2, changed]** On release, the webview sends the drag **delta** (final space), not the absolute position: the host applies it to the numbers in the current text, so a drag made before the last live update arrived is still right. The host:
  1. Inverts the part's slot transform chain (`nodeOffset` with X mirroring, `nodeMove`, `nodeRotate`) to get the **written** coordinates.
  2. Replaces only the three number spans of each node row (source spans from the SJSON parser), keeping formatting and comments. Rounds to 4 decimals unless the file uses another precision.
  3. Applies the edit to the **open document buffer** as one `WorkspaceEdit`, so Ctrl+Z in the text editor undoes a drag.
- The viewer re-resolves from the unsaved buffer (a VFS overlay of dirty open documents), so it doesn't wait for a save. Saving behaves as today.
- **[built E2]** Inversion is numeric: Newton steps on the real forward transform (`nodePosition`), so every op combination works; it refuses when the target needs a node to cross x = 0 while its offset mirrors. Code: `src/edit/nodeEdit.ts`.
- **Refused edits** (HUD explains, nodes show a 🔒):
  - The file is inside a game zip (read-only).
  - A coordinate is a `$variable` or an `"$=expression"`.
  - The node row is generated or comes from a `$component`.

## 6. Messages (new)
Host → webview (**[built]** as `EditFocusMsg` in `src/protocol/messages.ts`; `candidates` and `locked` come later):
- `edit/focus` `{ focus: { partName, partPaths, rows, cursor, attachments, attachBeams, meshGroups, locked } | null, note?, pinned }`
- **[built E2]** `edit/result` `{ ok, nodes, message? }`; webview → host `edit/moveNodes` `{ moves: [{ node, delta }] }`
- `edit/result` `{ ok, message?, changed: NodeId[] }`

Webview → host:
- `edit/mode` `{ on, partPath? }`, `edit/pin` `{ pinned }`, **[built]** `edit/focusPart` `{ partPath }`, `inspect/beam` `{ index }` (answered with `inspect/beam` `{ index, details }`), `reveal` `{ src, preserveFocus? }`
- `edit/moveNodes` `{ part, moves: { id, pos: [x, y, z] }[] }`

Each gets e2e fixture coverage (`test/e2e/webview.fixture.test.ts`).

## 7. Steps
| | Step | Done when |
|---|---|---|
| E1 | Edit mode, focus from text cursor, four tiers, opacity sliders, attachments (read-only) | Moving the cursor through a jbeam highlights rows on the model |
| E2 | Translate one node with the gizmo, inverse slot transform, write to buffer, locks, undo | Dragging a node changes the right numbers; Ctrl+Z undoes it |
| E3 | Multi-select, rotate/scale, pivots, mirror X | Whole cage can be placed and oriented by hand |
| E4 | Snapping to mesh vertices/edges/faces and nodes | Nodes land exactly on the mesh |
| E5 | Create/delete nodes and beams; "connect to nearest attachment candidate" | A new structure can be built in the viewer |
| E6 | The same operations as CLI + MCP tools, plus overlays | An agent can propose and the user confirms in the viewer |

## Open questions
- Should a drag **auto-save** (game hot-reloads jbeam on save) or leave the buffer dirty?
- Mirror partner rule: name-based (`l`/`r`), position-based, or both?
- Beams of the focus part to attachment nodes: same colour as focus beams, or their own colour?
- Should Edit mode also follow the cursor in `.pc` files (focus = the part named on that line)?
