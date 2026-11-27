import { LineIndex } from './LineIndex';
import { bomOffset, isParseFailure, SjsonReader, type ParseIssue } from './sjson';

/** What the index needs to know about one part, without parsing its sections. */
export interface SkimPart {
  name: string;
  /** Offsets of the part's `{ ... }` value in the file text. */
  start: number;
  end: number;
  /** 0-based line/col of `start`. */
  line: number;
  col: number;
  /** Normalised slotType(s); null = missing or invalid (the game ignores such parts). */
  slotTypes: string[] | null;
  /** information.name (UI description). */
  title?: string;
  authors?: string;
  isAuxiliary?: boolean;
}

export interface SkimIssue extends ParseIssue {
  line: number;
  col: number;
}

export interface SkimResult {
  parts: SkimPart[];
  /** True when the game would reject the whole file (a syntax error). */
  failed: boolean;
  issues: SkimIssue[];
}

function asStringArray(v: unknown): string[] | null {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')) return v as string[];
  return null;
}

/**
 * Scan a .jbeam file: list its parts and their spans, and read only `slotType` and `information`.
 * All other sections are skipped without building objects. Syntax rules are the same as parseSjson.
 * Like the game, a syntax error rejects the whole file; parts found before the error are still
 * returned, so the UI can show them as rejected.
 */
export function skimJbeam(text: string): SkimResult {
  const r = new SjsonReader(text, bomOffset(text), null);
  const parts: SkimPart[] = [];
  let failed = false;

  const readPart = (name: string): void => {
    const c = r.ws();
    const start = r.i;
    if (c !== 123) {
      r.skipValue();
      r.warn(`Top-level entry "${name}" is not an object; the game ignores it`, start);
      return;
    }
    r.i++;
    let slotTypeRaw: unknown;
    let info: unknown;
    for (;;) {
      const d = r.ws();
      if (d === 125) {
        r.i++;
        break;
      }
      if (d < 0) r.fail('Unterminated object (missing })', start);
      const key = r.key(d);
      r.separator(key);
      if (key === 'slotType') slotTypeRaw = r.value();
      else if (key === 'information') info = r.value();
      else r.skipValue();
    }
    const slotTypes = asStringArray(slotTypeRaw);
    const part: SkimPart = { name, start, end: r.i, line: 0, col: 0, slotTypes };
    if (!slotTypes) r.warn(`Part "${name}" has no valid slotType; the game ignores it`, start);
    if (info && typeof info === 'object' && !Array.isArray(info)) {
      const o = info as Record<string, unknown>;
      if (typeof o.name === 'string') part.title = o.name;
      if (typeof o.authors === 'string') part.authors = o.authors;
      if (typeof o.isAuxiliary === 'boolean') part.isAuxiliary = o.isAuxiliary;
    } else if (slotTypes) {
      r.warn(`Part "${name}" has no "information" block`, start);
    }
    parts.push(part);
  };

  try {
    const c = r.ws();
    if (c === 123) {
      r.i++;
      for (;;) {
        const d = r.ws();
        if (d === 125) {
          r.i++;
          break;
        }
        if (d < 0) r.fail('Unterminated object (missing })', 0);
        const name = r.key(d);
        r.separator(name);
        readPart(name);
      }
      if (r.ws() >= 0) r.warn('Content after the root object is ignored by the game');
    } else if (c === 91) {
      r.fail('A .jbeam root must be an object of parts, not an array');
    } else {
      // implicit root object
      for (;;) {
        const d = r.ws();
        if (d < 0) break;
        const name = r.key(d);
        r.separator(name);
        readPart(name);
      }
    }
  } catch (e) {
    if (!isParseFailure(e)) throw e;
    failed = true;
    r.issues.push({ severity: 'error', message: e.message, offset: e.offset });
  }

  // duplicate part names inside one file: the later one wins (Lua table)
  const seen = new Map<string, number>();
  parts.forEach((p, idx) => {
    const prev = seen.get(p.name);
    if (prev !== undefined) r.warn(`Part "${p.name}" is defined twice in this file; the later one wins`, p.start);
    seen.set(p.name, idx);
  });
  const deduped = parts.filter((p, idx) => seen.get(p.name) === idx);

  const lines = new LineIndex(text);
  for (const p of deduped) Object.assign(p, lines.position(p.start));
  const issues = r.issues.map((i) => ({ ...i, ...lines.position(i.offset) }));
  return { parts: deduped, failed, issues };
}
