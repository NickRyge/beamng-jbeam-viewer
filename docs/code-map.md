# Code map

There are two runtimes. The **extension host** (Node) does all the I/O and BeamNG logic. The **webview** (browser, three.js) only renders. They talk through `src/protocol/messages.ts`.

```
src/
  extension.ts              Commands, lazy mounting of sources, opening panels
  vfs/                      Layered virtual filesystem (like the game's)
    vpath.ts                VPath normalisation ("/vehicles/..."), case-insensitive keys
    types.ts                IFileSource interface
    LooseDirSource.ts       Unpacked folder (mods, the workspace)
    ZipSource.ts            Zip archive; reads only the central dir, inflates entries on demand
    VirtualFS.ts            Priority layering: resolve / resolveAll / list / read
    mountSources.ts         Finds the game path; mounts workspace > extraMods > game zips
    OverlaySource.ts        Text of edited .jbeam editors above every source (volatile: never cached); absPath -> real file
  catalog/
    VehicleCatalog.ts       Models + .pc files from listings; info.json Type + type filter (visibleVehicles)
    VehiclesTree.ts         Sidebar "Vehicles" tree (mod vehicles first, hidden-count row); click a config to open the viewer
  jbeam/
    parse/sjson.ts          SJSON parser, game-accurate (see DESIGN §2.2); SpanTable = value -> source offsets
    parse/LineIndex.ts      offset -> line/col
    parse/skim.ts           Fast scan of a .jbeam: part names, slotType, information, byte spans
    index/PartIndex.ts      Per-namespace part -> file index (parts, bySlotType, rejected, diagnostics); getPart()
    index/SkimCache.ts      Skim results cached by file fingerprint; JSON file in extension global storage
    resolve/PartStore.ts    io.getPart: parse a part's span, tag rows with SrcRef, normalise slots -> slots2
    resolve/SlotResolver.ts slotSystem.findParts: slot tree, journal (post-order) + journalC (pre-order)
    resolve/variables.ts    variables + components + processParts ($var, $=expr, $.prefix, slot variables)
    resolve/expression.ts   Sandboxed Lua 5.1 expression interpreter for "$=" (no eval)
    resolve/unify.ts        unifyParts: fold children into parents (slotOptions rows, $+ merges)
    resolve/tableSchema.ts  Header rows, scope/row modifiers, disable, ids
    math/nodeTransform.ts   nodeRotate/Offset/Move with BeamNG quaternion conventions
    math/propTransform.ts   Relocated-prop orientation (ref frame + baseRotation + Rx(90)), derived from vanilla
    assemble/skins.ts       Skins from paint_design / skin_* parts -> material name candidates M.<slot>.<name>
    assemble/assemble.ts    Unified root -> nodes, beams, flexbodies (+wheel-generated groups), props (ref frame,
                            targetPos), glowMap
    loadVehicle.ts          The pipeline in loader.lua order; returns tree, assembled, variables, diagnostics, timings
    Diagnostics.ts          error/warning/info list with SrcRef
    util/jtable.ts          Lua-table helpers (deepcopy keeping SRC, isDict, tableMerge, sign)
  edit/nodeEdit.ts          Write-back (pure): node rows + coordinate spans in the current text, lock reasons,
                            solveWritten (inverts slot transforms), planNodeMoves (drag delta -> text edits)
  config/PcFile.ts          .pc parsing (format, parts, partsTree, vars, paints, mainPartName)
  mesh/cdae.ts              .cdae decoder (header-only read + full zstd/msgpack body); see docs/cdae.md
  mesh/dae.ts               Collada reader (tiny XML DOM, node matrices, triangles/polylist/polygons, 2 UV sets)
  mesh/geometry.ts          Object -> triangles (best LOD, strips/fans, node transform chain, material groups)
  mesh/MeshIndex.ts         Object name -> shape file per namespace; uses the game's temp/ cdae cache for mod .dae
  material/MaterialIndex.ts *.materials.json by mapTo/name; v1.5 + legacy keys; .png->.dds texture resolution
  texture/dds.ts            DDS parser (BC1-5, BC7, RGBA), size cap by dropping top mips
  scene/SceneAssets.ts      Per-view assets: resolve flexbody meshes, stream geometry, glowMap-aware materials, textures
  scene/reload.ts           Live reload planning (pure): classify changes, invalidations, affected viewers, debouncer
  scene/runVehicleView.ts   Host pipeline for one view (no vscode import): load -> post all messages; used by
                            the extension and the e2e tests. runVehicleUpdate: live structure update (vehicle/update)
                            when only jbeam text changed, or 'full' / 'syntax'
  scene/buildWireframe.ts   LoadedVehicle -> compact WireframeMsg + flexbody instances + TreeNode for the webview
  scene/focus.ts            Edit mode (pure): text cursor -> focus part, rows on the cursor line, attachment nodes
                            (beams / other parts' beams / props / flexbody groups) as indices for the webview;
                            cursorForPart/partSrc (focus a part picked in the viewer), beamDetails (beam card)
  util/pmap.ts              Promise map with a concurrency limit
  skin/project.ts           Skin project document (pure, shared with the webview): SkinDoc with layers (shapes, groups),
                            blank skin, parse/validate, serialize, layer tree helpers (walk/find/ids/effective flags,
                            ancestors/outermost) and tree edits (group, ungroup, move above/below/into), image layers
                            (safe image names, the files a document uses), fades (stops parse/format, opacity at a point),
                            layer clipboard (parse, clone with new ids,
                            insert above the selection),
                            export file names (<name>.png, _metallic, _roughness)
  skin/fonts.ts             Font files (pure): readFontFaces (family/style/weight/width/italic from the name, OS/2 and fvar
                            tables, read through a callback so only those tables are read; each named instance of a variable
                            font and each font of a .ttc is a face), extractFace (one face of a collection as a font of its
                            own), matchFace (the face that stands in for a family + style)
  skin/fontScan.ts          The computer's fonts (Node fs): font folders per platform (system + user), scanFonts (every face,
                            each family + style once), faceBytes (what the webview loads)
  skin/style.ts             Layer style (pure): copy (fill, tint, line width, text settings, opacity, repeat, fade relative to the drawn
                            bounds), paste (fade mapped onto the target; onto a group the fill goes to its layers), clear
  skin/mirror.ts            Mirror a layer to the other side of the car (pure): partner part names (side tokens swapped),
                            fitAffine (least-squares placement of a piece, with its misfit), similar (nearest turn + even
                            size), mirrorLayer (an overlay placed by the piece under the layer's centre: same shape, fade,
                            repeat; pictures read forwards), remirror (a linked mirror redone, keeping its ids, name, flags).
                            The link itself (mirror: {of, linked}) and linkedMirror / mirrorOf are in skin/project.ts
  skin/pattern.ts           Pattern tiles (pure): built-in tiles (prism, dots, lines, noise), stretch to 0..1, the
                            value a pattern paints per map (fill..pattern material)
  skin/transform.ts         Skin geometry in document pixels (pure): extent with repeats, resize a box by a handle, rotate/scale layers about a
                            pivot, flip h/v in place (drawn bounds with repeats; a picture's flip flag), polygon point move/insert/remove,
                            placement (centre/size/rotation) get/set
  skin/files.ts             Skin project files on disk (no vscode): save/open the .skin.json (writeFileSafely: temp file +
                            rename), the undo history <name>/history.json (write/readHistory), writeRenders (pictures into
                            <name>/renders/), write an export into
                            <project dir>/<name>/ after checking PNG sizes and the "never over a used texture" guard;
                            ImageStore (picture bytes of image layers: unique names, write to / read from <name>/images/)
  skin/relief.ts            Relief (pure): heights -> normal map bytes (normalBytes; RELIEF_MAX, HEIGHT_STEPS), blurAlpha (the bevel's
                            Gaussian as 3 box blurs); webview/reliefGlsl.ts: the same normal rule in GLSL for the live views; the heights are drawn
                            by SkinRaster.heightField (webview/skinEdit.ts); the format is material.relief (project.ts)
  skin/subpart.ts           Mesh subparts (pure): a clip's chosen triangles kept as skin-UV centroids (triKey); PartTris (find the
                            triangles of stored points, brush hits, linked pieces, subset); mirrorPoints. Lasso/brush steps
                            are SubpartStep in project.ts; mirrorLasso in mirror.ts; drawn by paintPartArea (webview/skinEdit.ts)
  skin/guides.ts            Guides on the flat skin (pure): SkinGuide {id, at, angle}, snapDelta (where a move lands: nearest guide,
                            or two guides' crossing), snapTurn (a turn that lines an edge up with a guide), snapPointsOf (box edges + centre), guideAt, parseGuide, rulerStep
  skin/agentOps.ts          Agent operations on a skin document (pure): applyAgentOps (the edit_skin ops on a copy, checked by
                            parseSkinDoc; refs "$name"), agentView (rounded layer JSON), layerOutline (id + group path)
  agent/                    Agent (MCP) access to the skin editor, see docs/agent-mcp.md
    mcpServer.ts            McpServer: MCP over HTTP on 127.0.0.1 (JSON-RPC, token, Origin/Host checks); no vscode
    tools.ts                The MCP tools (skinTools) and guide resource; EditorBridge; no vscode
    guide.ts                SKIN_GUIDE: how to make a skin with the editor, for the agent (keep in step with project.ts)
    host.ts                 AgentHost (vscode): server from the settings, token, bridge to the active viewer's webview,
                            the "Set Up Agent Access (MCP)" command
  protocol/
    messages.ts             Typed host <-> webview messages (PROTOCOL_VERSION)
  viewer/
    ViewerPanel.ts          Webview panel: message queue until 'ready', records webview errors and sent focus (openPanels)
    html.ts                 The page HTML (pure function; shared with the e2e harness)
    problems.ts             Index diagnostics -> Problems panel (files on disk only)
    reveal.ts               Click-to-source: open file (disk) or beamng-vfs: read-only doc (zip) at the line
  webview/
    main.ts                 three.js wireframe (Points + LineSegments, unlit), part tree with per-slot
                            visibility, Problems tab, hover/click picking -> 'reveal'; JBeam mode (Render|JBeam switch,
                            edit bar, HUD, part overview, click cards, back/forward history, Frame / F, move gizmo -> edit/moveNodes); the extension
                            tracks the jbeam text cursor (cursorOf/postFocus/focusPart in extension.ts)
    agent.ts                SkinAgent: the agent requests on the live skin editor (state, parts, layer parts, apply, render,
                            mirror, select, undo); AgentContext is what main.ts hands in
    groupEdit.ts            E3 math (pure): group transform about a pivot, mirror partners (l/r name, else -x), centre
    skinEdit.ts             shapePath (shape -> Path2D in image pixels); SkinRaster: draws a skin document per map (colour/metallic/roughness) into live CanvasTextures
                            at the live quality's width (LIVE_QUALITY; capped at the export size and the GPU limit)
                            (flipY off: row 0 = v 0, like the skin PNGs), and at export size into PNGs (data maps red-only or grey);
                            image layers from decoded pictures (own colours, or the alpha filled with the material, cached);
                            patterns (tile coloured per map, CanvasPattern anchored at the image corner)
    skinText.ts             Text layers: SkinFonts (the host's font list; each face loaded from its bytes under an alias of
                            its own when first used; stand-in Arial for a font the computer lacks; problems for the HUD),
                            layoutText (lines, widths, block height), TextBoxes (a text's box follows its text and type
                            settings; a box changed by handles or a mirror sets size / width)
    fontPicker.ts           The Text section's font picker: every family in its own face, recent ones first, search,
                            hover / arrows try a family live, Enter / click keeps it, Esc goes back
    skinView.ts             Skin editor flat view: own WebGL context, pan/zoom, channel view, layout/mask/reference guides,
                            screenMap (UV -> canvas pixels), renderImage (the whole sheet offscreen, plain or with mask +
                            layout, for Render PNGs), flipRows / encodePng
    skinTools.ts            Skin editor tools on the flat view: select/move, rect/ellipse/polygon/line, picking (Path2D),
                            group-aware picking (click = outermost group, double-click = one level in), handles
                            (resize/rotate/point/scale), selection edits (nudge/delete/duplicate/group/ungroup/flip; copy, paste,
                            clear style with the copied style kept here), guides (rulers: drag out, select, move, turn,
                            remove; snapping of moves, points, handles and new shapes; Alt frees), overlay
                            (outlines, handles, polygon guide, guides, rulers); edits via ToolHost
    skinPanel.ts            Skin editor layers dock: the list (visibility, lock, rename, restack, fold, drag rows to reorder/nest,
                            group/ungroup, effect lines, Background row, right-click menu) and the style pane under it
                            (fill, pattern, fade, repeat, opacity, placement in export pixels; image tint; fold, resize)
    skinLayout.ts           Skin mode layout: car | tool rail | flat skin | layers dock; the two draggable dividers
                            (CSS variables, car share kept as a fraction, remembered in local storage), top bar height
    facePick.ts             Subpart brush on the car: FacePicker draws a part's triangles as ids behind the car (depth only)
                            offscreen and reads the visible ones under a round brush
    locate.ts               Skin editor "where is this?" markers (blinking ring sprites, on top) for the car and the flat
                            view; the lookups are MeshLayer.skinUvAt (car hit -> skin UV) and skinPointsAt (UV -> car spots); skinMirrorPieces
                            (the skin sheet's pieces, the piece at a UV, each piece's placement onto its partner piece)
    textures.ts             Host texture message -> three.js texture (shared by the car view and the flat view)
    triangles.ts            Collision/aero triangles: front face by type, back face magenta, outlines, picking
    editWire.ts             Edit-mode wire: focus / attachment / mesh-bound / cursor tiers drawn on top (round
                            nodes), selection rings, fat cursor/selected/attachment beams, overlap-culled HTML labels
    meshes.ts               Flexbody + prop meshes, light markers + cones (Instance), PBR layer views (one shader,
                            uniform 'layer'; lazy per-layer textures), materialAt() for hover, shared geometry, unlit
                            ShaderMaterial per slot (decal polygon offset), compressed texture upload
                            (S3TC/RGTC/BPTC), selection overlay, picking targets; Lit preview (PMREM studio env,
                            split-sum IBL, clear coat, ACES) as layer 9 of the same shader; edit-mode tiers (x-ray ghost for
                            context, see-through 'fade' variants sharing the slot material's uniforms)
test/
  vfs.test.ts               Unit tests (vpath, layering, catalog)
  sjson.test.ts             Grammar cases from ljson.lua, spans, lines
  partIndex.test.ts         Skim, duplicates, rejected files, namespace order, cache
  resolve.test.ts           Expressions, tableSchema, node ops, fixture car (defaults/.pc/vars/fallbacks)
  focus.test.ts             Edit-mode focus: part from cursor, cursor rows, attachments, notes, part focus, beam details
  liveUpdate.test.ts        Unsaved text -> overlay -> vehicle/update; syntax errors keep the last good version
  groupEdit.test.ts         Mirror partners, group transform about the pivot
  nodeEdit.test.ts          Row/cell spans, header order, locks, transform inversion, delta planning, number format
  helpers/fixtureCar.ts     Small jbeam fixture (one row per line) for focus and live-update tests
  integration/timing.probe.test.ts  Resolve / re-index timings on the patrol ETK800
  integration/triwinding.probe.test.ts  Which side of a triangle faces out (vanilla bodies)
  helpers/MemorySource.ts   In-memory IFileSource for tests
  integration/game.test.ts  Real install + mod: mounting, catalog (env-gated)
  integration/jbeam.test.ts Real install + mod: index all jbeam, skim vs full parse, .pc/materials (env-gated)
  integration/loadVehicle.test.ts  Real configs end to end + webview message consistency (env-gated)
  integration/assets.test.ts       Patrol ETK800: meshes found, bbox vs nodes, materials, every texture parses
  integration/cdae.probe.test.ts   Prints etk800.cdae structure (incl. prop node pivots)
  integration/propfit.probe.test.ts  Evidence that in-place props keep their modelled pose at rest
  integration/steerfit.probe.test.ts Derivation of the relocated-prop rotation from vanilla steering wheels
  integration/lightfit.probe.test.ts / lightfit2.probe.test.ts  Light direction axis + baseRotationGlobal convention (220 vanilla lights)
  integration/spotfit.probe.test.ts  Relocated-prop rotation check with the police spotlight
  integration/matflags.probe.test.ts Survey of translucent material flags
  integration/modmesh.probe.test.ts  Lists every police-mod mesh used on the patrol ETK800 (file, node transform, bbox)
  propTransform.test.ts     Relocated-prop rotation regression (steering wheel numbers), frame translation, placementMatrix
  dds.test.ts               Synthetic DDS headers (DXT1, DX10 BC7 sRGB, ATI2, size cap)
  e2e/harness.ts            Real webview bundle + page HTML in headless Chrome/Edge (playwright-core, no download);
                            plays host messages, records page/console errors, state(), screenshots
  e2e/webview.fixture.test.ts   Always-on: synthetic vehicle through every message type and UI path
  e2e/webview.real.test.ts      runVehicleView on real vehicles -> real webview, textures; screenshots (env-gated)
  vscode/suite.ts           Runs inside a real VS Code extension host via the extension's exported testApi
  vscode/run.mjs            npm run test:vscode: downloads/uses VS Code, throwaway profile, opens the mod
media/icon.svg              Activity Bar icon
esbuild.mjs                 Builds dist/extension.js and dist/webview.js
vitest.config.mts           Tests run with --throw-deprecation
.vscode/launch.json         F5: test window with other extensions disabled, opens the police mod
```

Planned next: props in `assemble` + per-layer shader modes (M4), DAE loader (M5). See DESIGN.md §3.1.
