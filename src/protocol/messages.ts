/**
 * Typed messages between the extension host and the webview.
 * Both sides import this file. Bump PROTOCOL_VERSION on breaking changes.
 */
export const PROTOCOL_VERSION = 2;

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
  /** Part index of the vehicle dir and common (M1). */
  index?: NamespaceSummary[];
}

export type HostToWebview =
  | { type: 'vehicle/show'; version: number; vehicle: VehicleSummary };

export type WebviewToHost =
  | { type: 'ready'; version: number }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string };
