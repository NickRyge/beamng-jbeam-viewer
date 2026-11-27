import { parseSjson } from '../jbeam/parse/sjson';
import { isPlainObject, type JDict } from '../jbeam/util/jtable';

/** Newer configs store the chosen parts as a tree instead of a flat map. */
export interface PartsTreeNode {
  chosenPartName?: string;
  children?: Record<string, PartsTreeNode>;
}

/** A parts config (.pc), as the loader consumes it. */
export interface VehicleConfig {
  format?: number;
  model?: string;
  mainPartName?: string;
  /** Flat map: slot id (or slot path) -> part name. "" or "none" = leave empty. */
  parts?: Record<string, string>;
  partsTree?: PartsTreeNode;
  /** "$name" -> value */
  vars?: Record<string, unknown>;
  paints?: unknown[];
  licenseName?: string;
}

export interface PcParseResult {
  config: VehicleConfig;
  errors: string[];
}

/** Parse .pc text. Unknown keys are ignored; bad shapes become errors, not exceptions. */
export function parsePc(text: string): PcParseResult {
  const errors: string[] = [];
  const r = parseSjson(text, { spans: false });
  if (r.failed) errors.push(`Syntax error: ${r.issues[0]?.message}`);
  const raw = isPlainObject(r.value) ? (r.value as JDict) : {};
  const config: VehicleConfig = {};
  if (typeof raw.format === 'number') config.format = raw.format;
  if (typeof raw.model === 'string') config.model = raw.model;
  if (typeof raw.mainPartName === 'string') config.mainPartName = raw.mainPartName;
  if (typeof raw.licenseName === 'string') config.licenseName = raw.licenseName;
  if (isPlainObject(raw.parts)) {
    config.parts = {};
    for (const [k, v] of Object.entries(raw.parts)) {
      if (typeof v === 'string') config.parts[k] = v;
      else errors.push(`parts.${k} is not a string`);
    }
  }
  if (isPlainObject(raw.partsTree)) config.partsTree = raw.partsTree as PartsTreeNode;
  if (isPlainObject(raw.vars)) config.vars = { ...raw.vars };
  if (Array.isArray(raw.paints)) config.paints = raw.paints;
  return { config, errors };
}
