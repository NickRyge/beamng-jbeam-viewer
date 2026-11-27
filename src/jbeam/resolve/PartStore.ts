import type { Diagnostics } from '../Diagnostics';
import { PartIndex, type NamespaceIndex, type PartRef } from '../index/PartIndex';
import { LineIndex } from '../parse/LineIndex';
import { parseSjsonAt, type SpanTable } from '../parse/sjson';
import { deepcopy, getSrc, isPlainObject, setSrc, type JDict, type SrcRef } from '../util/jtable';
import { processTable } from './tableSchema';

/** A normalised slot (slots2 shape, as io.processSlotsDestructive produces). */
export interface SlotDef extends JDict {
  name: string;
  allowTypes: string[];
  denyTypes: string[];
  default?: string;
  description?: string;
}

/** A part as the slot system sees it: the raw jbeam dict plus partName and normalised slots2. */
export interface Part extends JDict {
  partName: string;
  slotType: string | string[];
  slots2?: SlotDef[];
}

interface FileText {
  text: string;
  lines: LineIndex;
}

/** Tag every array/object in `value` with its source line (follows the parser's SpanTable). */
function tagSources(value: unknown, spans: SpanTable, lines: LineIndex, vpath: string): void {
  if (typeof value !== 'object' || value === null) return;
  const sp = spans.get(value);
  if (sp) setSrc(value, { vpath, ...lines.position(sp.start) });
  if (Array.isArray(value)) for (const v of value) tagSources(v, spans, lines, vpath);
  else for (const v of Object.values(value)) tagSources(v, spans, lines, vpath);
}

/**
 * Lua `ipairs` over a row map keyed 1..n: stops at the first missing number.
 * Rows after a modifier dict or a disabled row are therefore dropped, exactly like the game.
 */
function ipairsRows<T>(rows: Map<string | number, T>): { list: T[]; dropped: number } {
  const list: T[] = [];
  for (let i = 1; rows.has(i); i++) list.push(rows.get(i)!);
  return { list, dropped: rows.size - list.length };
}

/** Port of io.processSlotsDestructive: `slots` (v1) and `slots2` both become slots2 SlotDefs. */
export function normalizeSlots(part: JDict, diag: Diagnostics): SlotDef[] | undefined {
  const partName = String(part.partName);
  if (Array.isArray(part.slots)) {
    const slots = part.slots as unknown[];
    const src = getSrc(slots);
    if (slots.length > 0 && Array.isArray(slots[0]) && (slots[0] as unknown[])[0] !== 'type') {
      diag.warn(`Slot section of part "${partName}" is missing its header; the game adds ["type","default","description"]`, src);
      slots.unshift(['type', 'default', 'description']);
    }
    const rows = processTable(slots, undefined, diag, `${partName}.slots`);
    if (!rows) {
      diag.error(`Slots section of part "${partName}" is invalid`, src);
      return [];
    }
    const { list, dropped } = ipairsRows(rows);
    if (dropped) diag.warn(`${dropped} slot(s) of "${partName}" are ignored by the game (they follow a modifier or disabled row)`, src);
    return list.map((r) => {
      const type = String(r.type);
      const slot = { ...r, name: (r.name as string) ?? type, allowTypes: [type], denyTypes: [] } as SlotDef;
      delete slot.type;
      const s = getSrc(r);
      if (s) setSrc(slot, s);
      return slot;
    });
  }
  if (Array.isArray(part.slots2)) {
    const rows = processTable(part.slots2 as unknown[], undefined, diag, `${partName}.slots2`);
    if (!rows) {
      diag.error(`slots2 section of part "${partName}" is invalid`, getSrc(part.slots2));
      return [];
    }
    const { list, dropped } = ipairsRows(rows);
    if (dropped) diag.warn(`${dropped} slot(s) of "${partName}" are ignored by the game (they follow a modifier or disabled row)`, getSrc(part.slots2));
    return list.map((r) => {
      const slot = r as SlotDef;
      if (!Array.isArray(slot.allowTypes)) slot.allowTypes = slot.allowTypes ? [String(slot.allowTypes)] : [];
      if (!Array.isArray(slot.denyTypes)) slot.denyTypes = slot.denyTypes ? [String(slot.denyTypes)] : [];
      return slot;
    });
  }
  return undefined;
}

/**
 * Loads parts on demand (io.getPart): looks the name up in the namespace order, parses only that
 * part's byte span, normalises its slots, and hands out a fresh deep copy each time.
 */
export class PartStore {
  private readonly files = new Map<string, Promise<FileText>>();
  private readonly parts = new Map<string, Promise<Part | undefined>>();

  constructor(
    readonly namespaces: readonly NamespaceIndex[],
    private readonly diag: Diagnostics,
  ) {}

  ref(name: string): PartRef | undefined {
    return PartIndex.getPart(name, this.namespaces);
  }

  /** Source position of a part's `{`. */
  srcOf(name: string): SrcRef | undefined {
    const r = this.ref(name);
    return r ? { vpath: r.vpath, line: r.line, col: r.col } : undefined;
  }

  async get(name: string): Promise<Part | undefined> {
    let p = this.parts.get(name);
    if (!p) {
      p = this.load(name);
      this.parts.set(name, p);
    }
    const part = await p;
    return part ? deepcopy(part) : undefined;
  }

  private file(ref: PartRef): Promise<FileText> {
    const key = `${ref.source.id}|${ref.vpath}`;
    let f = this.files.get(key);
    if (!f) {
      f = ref.source.read(ref.vpath).then((b) => {
        const text = b.toString('utf8');
        return { text, lines: new LineIndex(text) };
      });
      this.files.set(key, f);
    }
    return f;
  }

  private async load(name: string): Promise<Part | undefined> {
    const ref = this.ref(name);
    if (!ref) return undefined;
    const { text, lines } = await this.file(ref);
    const res = parseSjsonAt(text, ref.start);
    if (res.failed || !isPlainObject(res.value)) {
      this.diag.error(`Could not parse part "${name}": ${res.issues[0]?.message ?? 'not an object'}`, {
        vpath: ref.vpath,
        line: ref.line,
        col: ref.col,
      });
      return undefined;
    }
    tagSources(res.value, res.spans, lines, ref.vpath);
    const part = res.value as Part;
    part.partName = name;
    const slots2 = normalizeSlots(part, this.diag);
    delete part.slots;
    if (slots2) part.slots2 = slots2;
    return part;
  }
}
