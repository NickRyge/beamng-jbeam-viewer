/**
 * Typed messages between the extension host and the webview.
 * Both sides import this file. Bump PROTOCOL_VERSION on breaking changes.
 */
import type { AllPartPairs, PartPairs } from '../skin/partPairs';
import type { DataMode, SkinDoc, SkinExportMap, SkinHistory, SkinMap, SkinPreset } from '../skin/project';
import type { FontListEntry } from '../skin/fonts';

export const PROTOCOL_VERSION = 11;

export interface SrcRef {
  vpath: string;
  /** 0-based */
  line: number;
  col: number;
}

export interface NamespaceSummary {
  namespace: string;
  files: number;
  parts: number;
  rejected: number;
  errors: number;
  warnings: number;
  millis: number;
  cacheHits: number;
}

export interface VehicleSummary {
  model: string;
  /** The .pc that was picked, if any. */
  config?: string;
  configCount: number;
  jbeamCount: number;
  sources: string[];
  /** Part index of the vehicle dir and common. */
  index?: NamespaceSummary[];
}

/** Slot tree for the UI (mirrors SlotTreeNode, JSON-safe). */
export interface TreeNode {
  id: string;
  path: string;
  chosenPartName: string;
  partPath: string;
  decisionMethod: string;
  description?: string;
  slotSrc?: SrcRef;
  partSrc?: SrcRef;
  children: TreeNode[];
}

export interface DiagnosticMsg {
  severity: 'error' | 'warning' | 'info';
  message: string;
  src?: SrcRef;
  /** Where src lives: 'mod' = workspace, loose/zip mods, game cache; 'game' = game install. */
  origin?: 'mod' | 'game';
}

/**
 * Compact wireframe. Indices instead of repeated strings:
 * nodes[i] is at pos[3i..3i+2] (BeamNG space, Z up), belongs to partPaths[nodePart[i]],
 * and is defined at srcs[nodeSrc[i]] (-1 = unknown).
 */
export interface WireframeMsg {
  partPaths: string[];
  srcs: SrcRef[];
  nodeIds: string[];
  nodePos: number[];
  nodePart: number[];
  nodeSrc: number[];
  beamA: number[];
  beamB: number[];
  beamPart: number[];
  beamSrc: number[];
  /**
   * Collision/aero triangles (triangles + quads). Front face = (B-A)x(C-A), outward on vanilla bodies.
   * triKind: 0 normal, 1 NONCOLLIDABLE, 2 pressure group.
   */
  triA: number[];
  triB: number[];
  triC: number[];
  triPart: number[];
  triSrc: number[];
  triKind: number[];
}

export interface FlexbodyMsg {
  mesh: string;
  /** Key of the geometry ("<cdae vpath>#<object>"); undefined when the mesh was not found. */
  meshKey?: string;
  /** Column-major 4x4 in BeamNG space. */
  matrix: number[];
  partPath: string;
  src?: SrcRef;
  materialOverride: Array<[string, string]>;
  /** False when the game would not draw it (no nodes in its groups). */
  shownInGame: boolean;
}

export interface PropMsg {
  func: string;
  /** Mesh object name, or SPOTLIGHT / POINTLIGHT. */
  mesh: string;
  meshKey?: string;
  /** Rest position of the mesh origin / light (BeamNG space). Undefined = modelled position. */
  targetPos?: [number, number, number];
  /**
   * Rest orientation (column-major 3x3) applied to the mesh's LOCAL geometry, for relocated props.
   * Undefined = keep the modelled orientation.
   */
  targetRot?: number[];
  /** dir: unit vector the light shines along (BeamNG space) */
  light?: { kind: 'spot' | 'point'; innerAngle: number; outerAngle: number; range: number; color: [number, number, number]; dir: [number, number, number] };
  partPath: string;
  src?: SrcRef;
  materialOverride: Array<[string, string]>;
}

export interface VehicleLoadedMsg {
  mainPartName?: string;
  tree?: TreeNode;
  wireframe?: WireframeMsg;
  flexbodies: FlexbodyMsg[];
  props: PropMsg[];
  /** .pc paints (baseColor RGBA 0..1), used by materials with instanceDiffuse. */
  paints: Array<{ baseColor: [number, number, number, number] }>;
  diagnostics: DiagnosticMsg[];
  timings: Record<string, number>;
}

export interface MeshDataMsg {
  key: string;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  /** Second UV set (cdae tverts2); empty when the mesh has none. */
  uvs2: Float32Array;
  indices: Uint32Array;
  groups: Array<{ start: number; count: number; material: string }>;
  /** World position of the object's origin (props relocate meshes relative to it). */
  origin: [number, number, number];
  /** Column-major 4x4: object-local -> shape space (the cdae node chain). */
  nodeMatrix: number[];
}

export type LayerKind = 'baseColor' | 'normal' | 'roughness' | 'metallic' | 'ao' | 'opacity' | 'emissive';

export interface MaterialMsg {
  name: string;
  /** Texture VPaths per layer. */
  maps: Partial<Record<LayerKind, string>>;
  /** UV set per map (absent = 0). */
  uv: Partial<Record<LayerKind, number>>;
  /** Stage 1 of a layered material (skin livery): composited over stage 0 by its alpha × opacity map. */
  layer2?: {
    maps: Partial<Record<LayerKind, string>>;
    uv: Partial<Record<LayerKind, number>>;
    baseColorFactor: [number, number, number, number];
    roughnessFactor?: number;
    metallicFactor?: number;
    clearCoatFactor?: number;
    clearCoatRoughness?: number;
  };
  baseColorFactor: [number, number, number, number];
  roughnessFactor?: number;
  metallicFactor?: number;
  /** Clear coat lacquer (lit preview) */
  clearCoatFactor?: number;
  clearCoatRoughness?: number;
  opacityFactor?: number;
  emissiveFactor?: [number, number, number];
  alphaTest: boolean;
  alphaRef: number;
  /** Blended (translucent with a blend op other than "None"). */
  translucent: boolean;
  /** translucentZWrite */
  zWrite: boolean;
  doubleSided: boolean;
  usesPaint: boolean;
  /** Tagged "decal": drawn on top of coplanar surfaces (polygon offset). */
  decal: boolean;
  /** Where the material is defined (materials.json). */
  src?: SrcRef;
}

export type TextureMsg =
  | {
      vpath: string;
      kind: 'compressed';
      format: 'bc1' | 'bc2' | 'bc3' | 'bc4' | 'bc5' | 'bc7' | 'rgba8';
      srgb: boolean;
      width: number;
      height: number;
      mips: Uint8Array[];
      completeChain: boolean;
    }
  | { vpath: string; kind: 'image'; mime: string; bytes: Uint8Array }
  | { vpath: string; kind: 'error'; message: string };

/** Indices into the wireframe nodes/beams and the flexbodies/props arrays of VehicleLoadedMsg. */
export interface RowSet {
  nodes: number[];
  beams: number[];
  triangles: number[];
  flexbodies: number[];
  props: number[];
}

/** How a node outside the focus part is tied to it (docs/editor-spec.md §3). */
export type AttachmentVia = 'beam' | 'otherBeam' | 'triangle' | 'flexbody' | 'prop';

/** Edit mode: the part the text cursor is in, and what it attaches to. */
export interface EditFocusMsg {
  partName: string;
  /** Slot paths using this part (usually one). */
  partPaths: string[];
  rows: RowSet;
  /** Rows on the cursor line. */
  cursor: RowSet;
  /** Nodes of other parts tied to the focus part. */
  attachments: Array<{ node: number; via: AttachmentVia[]; partPath: string }>;
  /** Beams of other parts that connect a focus node to a node outside it. */
  attachBeams: number[];
  /** Node groups the focus part's flexbodies bind to (a node only in these is "mesh-bound", drawn quietly). */
  meshGroups: string[];
  /** Focus nodes the gizmo can't move, and why (read-only file, $variables, row not in the part text). */
  locked: Array<{ node: number; reason: string }>;
}

/** A beam's properties after scope modifiers and vehicle options (what the game's loader sees). */
export interface BeamDetailsMsg {
  id1: string;
  id2: string;
  partName: string;
  /** Rest length in metres. */
  length: number;
  /** Scalar row properties, sorted: beam* keys first. */
  props: Array<[string, string | number | boolean]>;
  src?: SrcRef;
}

/** A triangle's properties: set on the row (after modifiers), and the game defaults for the rest. */
export interface TriangleDetailsMsg {
  ids: [string, string, string];
  partName: string;
  /** m² */
  area: number;
  fromQuad: boolean;
  props: Array<[string, string | number | boolean]>;
  /** Physics values not set on the row, with the default the game uses (jbeam/stage2.lua). */
  defaults: Array<[string, string | number]>;
  src?: SrcRef;
}

/** Skin editor file actions (docs/texture-editor-spec.md section 4). */
/** What a picked / pasted picture is for: a new image layer (default) or the selection's pattern tile. */
export type SkinImagePurpose = 'layer' | 'pattern';

export type SkinAction = 'new' | 'open' | 'save' | 'saveAs' | 'export' | 'render' | 'image' | 'pasteLayers' | 'preset' | 'pairs';

export type HostToWebview =
  | { type: 'vehicle/show'; version: number; vehicle: VehicleSummary }
  /** reload: a live reload after file changes; the webview keeps camera, visibility, selection and layer. */
  | { type: 'vehicle/loaded'; version: number; data: VehicleLoadedMsg; reload?: { changed: string[] } }
  | { type: 'vehicle/error'; version: number; message: string }
  /**
   * Live update after .jbeam text changes (also unsaved): nodes, beams, placements, tree, diagnostics.
   * Uses only meshes/materials the webview already has; camera, mode, focus and selection stay.
   */
  | { type: 'vehicle/update'; version: number; data: VehicleLoadedMsg; changed: string[]; millis: number }
  /** A short status for the HUD (e.g. a syntax error while typing); empty clears it. */
  | { type: 'vehicle/note'; text: string }
  /** Answer to edit/moveNodes. ok: the text was changed (a vehicle/update follows); else message says why. */
  | { type: 'edit/result'; ok: boolean; nodes: number[]; message?: string }
  | { type: 'mesh/data'; mesh: MeshDataMsg }
  /**
   * skinTemplates: for a config without a skin, per slot, a skin material the vehicle offers for it; the skin
   * editor uses it in place of the slot's material (layout, mask, a skin stage to paint into).
   */
  | { type: 'materials'; materials: Record<string, MaterialMsg | null>; skinTemplates?: Record<string, MaterialMsg> }
  | { type: 'meshes/done'; diagnostics: DiagnosticMsg[]; millis: number }
  | { type: 'texture/data'; texture: TextureMsg }
  /** Edit mode focus; null = nothing focused (note says why). */
  | { type: 'edit/focus'; focus: EditFocusMsg | null; note?: string; pinned: boolean }
  /** Resolved properties of one beam (answer to inspect/beam). */
  | { type: 'inspect/beam'; index: number; details: BeamDetailsMsg }
  | { type: 'inspect/triangle'; index: number; details: TriangleDetailsMsg }
  /** Do what the skin bar's button does (the VS Code tests drive the editor through this). */
  | { type: 'skin/command'; action: SkinAction; width?: number; data?: DataMode }
  /** Performance probe (tests): drag a shape in the skin editor for `ms`, then log the frame timings. */
  | { type: 'debug/skinProbe'; ms: number }
  /** The user's material presets (kept by VS Code for every project); sent on open and after every change. */
  | { type: 'skin/presets'; presets: SkinPreset[] }
  /** The mirror's part pairs the user fixed (M4), by vehicle model (kept by VS Code); sent on open and after every change. */
  | { type: 'skin/pairs'; pairs: AllPartPairs }
  /** Select every layer in the skin editor, like Ctrl+A (the VS Code tests use it before Copy). */
  | { type: 'debug/skinSelectAll' }
  /** The fonts installed on this computer (answer to skin/fonts), for text layers. */
  | { type: 'skin/fonts'; faces: FontListEntry[] }
  /** One face's bytes (answer to skin/fontData): a font file of its own; error: it can't be read. */
  | { type: 'skin/fontData'; id: number; bytes?: Uint8Array; error?: string }
  /** An agent's request (MCP) for the skin editor; the webview answers with 'agent/reply' and the same id. */
  | { type: 'agent/request'; id: number; req: AgentRequest }
  /**
   * Answer to a skin file action. ok false + cancelled: the user closed a dialog. open/new: `doc` is the
   * document to edit (new: null = a blank skin). save/export: `path` is the project file; export: `files` written.
   * open: `images` are the pictures of its image layers (`missing`: not found). image: the picked picture, stored
   * in the project as `image.file`. save: `missing` = image files it had no picture for.
   */
  | {
      type: 'skin/result';
      action: SkinAction;
      ok: boolean;
      cancelled?: boolean;
      message?: string;
      path?: string;
      doc?: SkinDoc | null;
      files?: string[];
      images?: Array<{ file: string; bytes: Uint8Array }>;
      missing?: string[];
      image?: { file: string; name: string; bytes: Uint8Array };
      /** image: what the picture is for (echoed from the request; default a new image layer) */
      purpose?: SkinImagePurpose;
      /** pasteLayers: the project file name each pasted picture got (old -> new) */
      renamed?: Record<string, string>;
      /** open: the project's saved undo history */
      history?: SkinHistory;
      /** save: it was an autosave */
      auto?: boolean;
    };

/**
 * A request from the agent (MCP tools, src/agent/tools.ts) to the skin editor; answered by 'agent/reply'.
 * See docs/agent-mcp.md.
 */
export type AgentRequest =
  | { op: 'state'; layers: boolean }
  | { op: 'layers'; ids: string[] }
  | { op: 'parts' }
  | { op: 'layerParts'; ids?: string[] }
  | { op: 'render'; views: string[]; width: number }
  | { op: 'apply'; ops: unknown }
  | { op: 'mirror'; ids: string[] }
  | { op: 'select'; ids: string[] }
  | { op: 'undo'; steps: number };

export type WebviewToHost =
  | { type: 'ready'; version: number }
  /** preserveFocus: show the row but keep keyboard focus in the viewer (edit mode). */
  | { type: 'reveal'; src: SrcRef; preserveFocus?: boolean }
  | { type: 'texture/request'; vpath: string }
  | { type: 'capabilities'; compressed: string[] }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string }
  /** Edit mode toggled in the viewer. */
  /** partPath: the part selected in the render view, to focus right away. */
  | { type: 'edit/mode'; on: boolean; partPath?: string }
  /** Focus this part (from the overview list or a click on the ghost car). */
  | { type: 'edit/focusPart'; partPath: string }
  /** Ask for a beam's resolved properties (index into the wireframe beams). */
  | { type: 'inspect/beam'; index: number }
  | { type: 'inspect/triangle'; index: number }
  /** Gizmo released: move these nodes by `delta` (final BeamNG space) in the jbeam text, unsaved. */
  | { type: 'edit/moveNodes'; moves: Array<{ node: number; delta: [number, number, number] }> }
  /** Keep the current focus while the cursor moves elsewhere. */
  | { type: 'edit/pin'; pinned: boolean }
  /**
   * Write the project file: to `path`, or ask where (no path, or saveAs). `history`: the undo steps, saved next to
   * it; `auto`: an autosave (echoed in the result).
   */
  | { type: 'skin/save'; doc: SkinDoc; path?: string; saveAs?: boolean; auto?: boolean; history?: SkinHistory }
  /** Open / start a project; `dirty`: ask before dropping unsaved changes. */
  | { type: 'skin/open'; dirty: boolean }
  | { type: 'skin/new'; dirty: boolean }
  /** Pick a picture for a new image layer (the host shows the dialog and keeps the bytes for the project). */
  | { type: 'skin/image'; purpose?: SkinImagePurpose }
  /** A picture pasted from the clipboard: store it in the project like a picked file (answered as action 'image'). */
  | { type: 'skin/pasteImage'; name: string; bytes: Uint8Array; purpose?: SkinImagePurpose }
  /** Save a material preset (replaces one with the same name) / delete one. */
  | { type: 'skin/savePreset'; preset: SkinPreset }
  | { type: 'skin/deletePreset'; name: string }
  /** Replace one vehicle's part pairs (M4; empty = all automatic again). */
  | { type: 'skin/savePairs'; model: string; pairs: PartPairs }
  /** Pictures that came with pasted layers: store them in the project (answered as action 'pasteLayers' with the names they got). */
  | { type: 'skin/pasteImages'; images: Array<{ file: string; bytes: Uint8Array }> }
  /** List the installed fonts (refresh: look in the font folders again, e.g. after installing one). */
  | { type: 'skin/fonts'; refresh?: boolean }
  /** The bytes of one listed face. */
  | { type: 'skin/fontData'; id: number }
  /** The answer to 'agent/request': a JSON-able result (render: PNG bytes, turned into base64 by the host) or an error. */
  | { type: 'agent/reply'; id: number; ok: boolean; result?: unknown; error?: string }
  /** Write rendered pictures (the flat skin, the car from fixed cameras) into the project's <name>/renders/ folder. */
  | { type: 'skin/render'; path: string; files: Array<{ name: string; bytes: Uint8Array }> }
  /** Write the rasterized maps (PNG bytes) into the saved project's export folder. */
  | { type: 'skin/export'; path: string; doc: SkinDoc; data: DataMode; files: Array<{ map: SkinExportMap; bytes: Uint8Array }> };
