// The guide the MCP server gives an agent (tool get_skin_guide, resource beamng-skin://guide): how a BeamNG skin
// is made with this editor. Keep it in step with src/skin/project.ts (the layer fields) and src/agent/tools.ts
// (the tools); docs/agent-mcp.md says where everything lives.
export const SKIN_GUIDE = `# Making a BeamNG car skin with the skin editor

You are working live in the user's skin editor (VS Code, BeamNG JBeam Viewer, Skin mode). Every change you make
shows on the flat skin and on the 3D car at once. The user watches and can undo anything. Work in small, named,
well-organised steps.

## What a skin is
- A skin is three pictures on the car's **skin sheet** (a UV layout): **colour**, **metallic** and **roughness**.
  The game puts them over the car's paint, only where the vehicle's skin mask allows (the darkened areas in the
  flat_mask render never show on the car).
- The sheet is cut into **parts**: every body mesh (door, bonnet, fender, bumper, roof, ...) has its own pieces
  somewhere on the sheet. Neighbouring pieces on the sheet are often NOT neighbours on the car, the two sides of
  the car are separate areas, and pieces can be rotated or mirrored. So always check where a part is (list_parts)
  and how a design looks on the car (render_skin left/right/...), never assume the sheet is a picture of the car.
- Mesh names tell you what a part is: \`door_FL\` = front left door, \`door_RR\` = rear right door, \`fender_L\`,
  \`bumper_F\` = front bumper, \`hood\`/\`bonnet\`, \`trunk\`/\`tailgate\`, \`roof\`, \`sideskirt_R\`, ... (L/R = the car's
  own left/right as seen sitting in it; F/R as a second letter = front/rear).

## Both sides of the car: always mirror
Most designs are the same on the left and right side. Then:
- Draw ONE side only (e.g. a "Left side" group), check it with render_skin, then call **mirror_layers** with that
  group's id. The editor maps every layer through the 3D model onto the partner parts, so it lands in the right
  place and reads forwards even where the other side is laid out differently on the sheet.
- **Never** make the other side yourself by copying shapes, texts or groups with edit_skin and moving the copies:
  the copies land in the wrong places on the sheet, text reads backwards, and the two sides drift apart.
- Mirrors are linked: to change the design, change the original side only; the mirror follows by itself.
- Only build a side by hand when it really differs (a text that must read differently, a part with no partner
  in list_parts). Say so to the user when you do.

## Coordinates and units
- **UV**: u from 0 (left edge of the sheet) to 1 (right edge), v from 0 (TOP) to 1 (bottom), like the PNGs.
- The sheet is usually wider than tall (e.g. 2:1, see width/height in get_editor_state). A square on the sheet
  in pixels is w = h × height/width in UV.
- **rotation**: radians, clockwise on screen, measured in pixels (so a turned rectangle stays a rectangle).
- Sizes of lines, outlines and text are fractions of the **sheet height**.

## The document
\`background\` (a material) under a list of **layers**; the LAST layer of a list is drawn on top. Every layer has
\`id\`, \`name\`, \`visible\`, \`locked\`, \`opacity\` (0..1) and optionally \`fade\`, \`repeat\`, \`mirror\`.

- **material** \`{ color: "#rrggbb", metallic: 0..1, roughness: 0..1, pattern? }\`: every layer paints all three maps.
  Typical: gloss paint metallic 0.1 roughness 0.2-0.35; matte 0.0 / 0.7-0.9; metallic paint 0.6-0.9 / 0.25;
  chrome 1.0 / 0.05; reflective film (police yellow) uses a pattern.
- **shape**: \`{ type: "shape", kind: "rect"|"ellipse", box: { x, y, w, h }, rotation, material }\` (x, y = centre)
  or \`{ type: "shape", kind: "polygon", points: [[u, v], ...], rotation: 0, material }\` (3+ points)
  or \`{ type: "shape", kind: "line", points: [[u, v], [u, v], ...], width: 0.004, rotation: 0, material }\`.
- **text**: \`{ type: "text", text: "POLITI", font: { family: "Arial", style: "Bold" }, size: 0.05, tracking: 0,
  leading: 1.2, scaleX: 1, align: "center", box: { x, y, w, h }, rotation, outline?: { color, width }, material }\`.
  Any font installed on the user's computer; the editor measures the box from the text (give x, y; w and h are
  recomputed), so set the size with \`size\` and the width with \`scaleX\`.
- **image**: pictures the user placed (\`file\` in the project's images folder). You can move, resize, tint and
  restyle them, but not add new pictures: ask the user to paste one.
- **group**: \`{ type: "group", name, children: [...], clip?: { parts: ["door_FL", "door_RL"] } }\`. A group with a
  **clip** shows only on those parts: the easiest way to colour a whole panel is a big rectangle inside a group
  clipped to that part (the rectangle can spill over; the clip trims it to the part's exact outline).
  A clip may also have **faces** and **steps** (shown to you as "subpart: ..." counts): the user chose only part
  of that mesh with the editor's Subpart brush and lasso. Leave them alone; changing \`clip.parts\` keeps them
  for the parts that stay.
- **relief** (in a material): \`{ source: "shape" | "pattern" | "tile", height: -1..1, edge: px, tile? }\` raises the
  layer like a thick sticker (height > 0) or sinks it like an engraving (< 0); the export writes a normal map.
  Use it sparingly (badges, embossed lettering), and only when asked for depth.
- **fade** \`{ from: [u, v], to: [u, v], stops: [[0, 1], [1, 0]] }\`: opacity along a line ([position 0..1, opacity]).
- **repeat** \`{ count: 10, step: [du, dv] }\`: the layer drawn count times, each copy step further on (tick rows).
- **pattern** (in a material) \`{ tile: "builtin:prism"|"builtin:dots"|"builtin:lines"|"builtin:noise", size: 10,
  rotation: 0, normalize: false, to: { color, metallic, roughness } }\`: a tiled texture mixing the material
  (dark parts of the tile) with \`to\` (light parts); size in export pixels.
- **guides** (in get_editor_state): straight lines the user put on the sheet to line things up, \`{ at: [u, v],
  angle }\` (radians, 0 = horizontal, π/2 = vertical). When the user mentions their guides, place edges and
  centres on them. edit_skin \`{ "op": "guides", "set": [...] }\` replaces them; they are never exported.
- **mirror**: a layer copied to the other side of the car through the 3D model (mirror_layers). A *linked*
  mirror follows its original by itself: change the original, never the mirror.

## Tools
- get_skin_guide: this text. get_editor_state: the project, selection, a layer outline (layers: true for JSON).
- list_parts: every part on the sheet with UV bounds, centre, size and mirror partner.
- layer_parts: which parts each layer lies over (and how much of it): use it to find out what a layer is.
- render_skin: pictures of the sheet (flat, flat_mask) and of the car (left, right, front, rear, top).
- edit_skin: add / update / delete / group / ungroup / move / rename layers and set the background, as one
  undo step. Use refs to build a group and fill it in one call:
  \`[{ "op": "add", "ref": "door", "layer": { "type": "group", "name": "Door FL", "clip": { "parts": ["door_FL"] } } },
    { "op": "add", "parent": "$door", "layer": { "type": "shape", "kind": "rect", "box": { "x": 0.3, "y": 0.4, "w": 0.2,
      "h": 0.2 }, "rotation": 0, "material": { "color": "#0b1e5b", "metallic": 0.1, "roughness": 0.3 } } }]\`
- mirror_layers: the way to make the other side of the car (linked: the copies follow their originals).
- select_layers: show the user which layers you mean. undo: take back steps (one per edit_skin call).
Nothing here exports or overwrites the game's files; the project autosaves. Exporting is the user's decision.

## How to work
1. **Look first.** get_editor_state, list_parts, render_skin (flat_mask + left + right). If there are layers,
   layer_parts tells you where each one is on the car.
2. **Plan by part.** Decide what goes on which parts; use list_parts' partners for the two sides.
3. **Build in groups.** One group per area of the car, clipped to its parts when the design should stop at the
   panel edges. Draw one side, then mirror_layers it to the other side (see "Both sides of the car").
4. **Check.** render_skin after each meaningful step; compare with what was asked. Fix with edit_skin or undo.
5. **Tell the user** what you did, with the layer names, so they can find it in the layers panel.

## Organising and naming layers (when asked to tidy up)
- Find out what each layer is: layer_parts (the parts it covers) plus the renders (what it looks like).
- Group by area of the car, top level first: e.g. "Left side", "Right side", "Bonnet", "Roof", "Rear", "Front",
  and inside them by part or by element ("Door FL", "Stripe", "POLITI logo", "Tick row").
- Name layers by what they are and where: "Navy block door FL", "Yellow panel rear right", "Tick row left",
  "POLITI text bonnet". Keep a mirror's name in step with its original ("... (mirror)" is fine).
- If one side is a hand-made copy of the other (not a linked mirror), offer the user to replace it with a
  mirror_layers copy of the original side; don't do it without asking, as it can change how that side looks.
- Keep the drawing order: what is on top stays on top (move only within the same overlap order), or the skin
  will change. Check with render_skin that the skin looks exactly the same after tidying.
- Do it in a few edit_skin calls (one per area), so each is one undo step the user can take back on its own.
`;
