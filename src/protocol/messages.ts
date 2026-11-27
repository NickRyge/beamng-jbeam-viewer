/**
 * Typed messages between the extension host and the webview.
 * Both sides import this file. Bump PROTOCOL_VERSION on breaking changes.
 */
export const PROTOCOL_VERSION = 3;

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
}

export interface VehicleLoadedMsg {
  mainPartName?: string;
  tree?: TreeNode;
  wireframe?: WireframeMsg;
  diagnostics: DiagnosticMsg[];
  timings: Record<string, number>;
}

export type HostToWebview =
  | { type: 'vehicle/show'; version: number; vehicle: VehicleSummary }
  | { type: 'vehicle/loaded'; version: number; data: VehicleLoadedMsg }
  | { type: 'vehicle/error'; version: number; message: string };

export type WebviewToHost =
  | { type: 'ready'; version: number }
  | { type: 'reveal'; src: SrcRef }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string };
