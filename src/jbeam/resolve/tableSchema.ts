/**
 * Port of lua/common/jbeam/tableSchema.lua: turns a jbeam table section (header row + rows +
 * modifier dicts) into keyed row dicts.
 *
 *   [["id","posX","posY","posZ"], {"group":"a"}, ["n1",0,0,0, {"nodeWeight":3}], ...]
 *   -> Map { "n1" => {name:"n1", posX:0, posY:0, posZ:0, group:"a", nodeWeight:3} }
 *
 * - A dict row merges into the running options ("scope modifier"); later rows inherit it.
 * - A dict after the last header column is a row-local modifier.
 * - Rows with `disable: true` (or `variables.disable`) are skipped.
 * - An `id` column becomes the row key (and `name`); otherwise the key is the 1-based row counter.
 */
import type { Diagnostics } from '../Diagnostics';
import { deepcopy, getSrc, isDict, isPlainObject, setSrc, tableMerge, type JDict } from '../util/jtable';

const SPECIAL: Record<string, number> = { FLT_MAX: Number.MAX_VALUE, MINUS_FLT_MAX: -Number.MAX_VALUE };

const TYPE_IDS: Record<string, number> = {
  NORMAL: 0,
  HYDRO: 6,
  ANISOTROPIC: 1,
  TIRESIDE: 1,
  BOUNDED: 2,
  PRESSURED: 3,
  SUPPORT: 7,
  LBEAM: 4,
  FIXED: 1,
  NONCOLLIDABLE: 2,
  SIGNAL_LEFT: 1,
  SIGNAL_RIGHT: 2,
  HEADLIGHT: 4,
  BRAKELIGHT: 8,
  RUNNINGLIGHT: 16,
  REVERSELIGHT: 32,
};

/** Lua replaceSpecialValues: FLT_MAX constants and "|A|B" bit flags (node materials NM_* count as 0 here). */
export function replaceSpecialValues(v: unknown): unknown {
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) v[i] = replaceSpecialValues(v[i]);
    return v;
  }
  if (isPlainObject(v)) {
    for (const k of Object.keys(v)) v[k] = replaceSpecialValues(v[k]);
    return v;
  }
  if (typeof v !== 'string') return v;
  if (v in SPECIAL) return SPECIAL[v];
  if (v.startsWith('|')) {
    let flags = 0;
    for (const p of v.split('|').slice(1)) flags |= TYPE_IDS[p] ?? 0;
    return flags;
  }
  return v;
}

export type Row = JDict;
/** Keyed rows in insertion order (Lua tables keyed by id or row number). */
export type RowMap = Map<string | number, Row>;

/**
 * Process one table section. Returns the row map, or undefined when the section is not a valid
 * table (Lua returns -1). `table` is not modified.
 */
export function processTable(
  table: unknown[],
  inputOptions: JDict | undefined,
  diag?: Diagnostics,
  sectionName = 'table',
): RowMap | undefined {
  const headerIn = table[0];
  if (!Array.isArray(headerIn) || headerIn.length === 0) {
    diag?.warn(`Invalid table header in "${sectionName}"`, getSrc(table));
    return undefined;
  }
  // the game mutates the header (marks the options column); keep that local
  const header = [...headerIn] as unknown[];
  const headerSize = header.length;
  const localOptions: JDict = (replaceSpecialValues(deepcopy(inputOptions ?? {})) as JDict) ?? {};
  const out: RowMap = new Map();
  let rowCounter = 1;

  for (let i = 1; i < table.length; i++, rowCounter++) {
    const rowValue = table[i];
    if (typeof rowValue !== 'object' || rowValue === null) {
      diag?.warn(`Invalid row in "${sectionName}": ${JSON.stringify(rowValue)}`, getSrc(table));
      continue;
    }
    if (isDict(rowValue)) {
      // scope modifier: applies to all following rows
      tableMerge(localOptions, replaceSpecialValues(deepcopy(rowValue)) as JDict);
      continue;
    }
    const row = rowValue as unknown[];
    const src = getSrc(row);
    if (row.length > headerSize + 1) {
      diag?.warn(`Row in "${sectionName}" is longer than its header (${headerSize} columns + options)`, src);
      continue;
    }

    const newRow: Row = deepcopy(localOptions);
    const cells = [...row];
    // inline options: first dict at/after the column past the header
    for (let rk = headerSize; rk < cells.length; rk++) {
      const rv = cells[rk];
      if (isDict(rv)) {
        tableMerge(newRow, replaceSpecialValues(deepcopy(rv)) as JDict);
        cells.length = rk; // Lua: rowValue[rk] = nil
        header[rk] = 'options';
        break;
      }
    }

    const vars = newRow.variables;
    const disabled = newRow.disable === true || (isPlainObject(vars) && vars.disable === true);
    if (disabled) continue;

    // Lua ipairs: stop at the first nil
    for (let rk = 0; rk < cells.length; rk++) {
      const rv = cells[rk];
      if (rv === undefined || rv === null) break;
      const key = header[rk];
      if (typeof key !== 'string') {
        diag?.error(`Row in "${sectionName}" has more cells than the header has columns`, src);
        continue;
      }
      newRow[key] = replaceSpecialValues(deepcopy(rv));
    }

    let newID: string | number = rowCounter;
    if (newRow.id !== undefined && newRow.id !== null) {
      newID = newRow.id as string | number;
      newRow.name = newRow.id;
      delete newRow.id;
    }
    if (src) setSrc(newRow, src);
    out.set(newID, newRow);
  }
  return out;
}
