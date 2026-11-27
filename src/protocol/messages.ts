/**
 * Typed messages between the extension host and the webview.
 * Both sides import this file. Bump PROTOCOL_VERSION on breaking changes.
 */
export const PROTOCOL_VERSION = 1;

export interface VehicleSummary {
  model: string;
  /** The .pc that was picked, if any. */
  config?: string;
  configCount: number;
  jbeamCount: number;
  sources: string[];
}

export type HostToWebview =
  | { type: 'vehicle/show'; version: number; vehicle: VehicleSummary };

export type WebviewToHost =
  | { type: 'ready'; version: number }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string };
