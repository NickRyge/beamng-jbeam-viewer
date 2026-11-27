/**
 * Port of lua/common/jbeam/variables.lua (getAllVariables, applySlotVars, apply, processParts).
 *
 * - Every part may declare a `variables` table (name, type, unit, category, default, min, max, …).
 * - The .pc `vars` override defaults; values are clamped to [min, max].
 * - A slot may set `variables: {"$x": value or "$=expr"}`. They apply to the chosen part and below.
 * - In part data:
 *   - a string "$name" is replaced by the variable's value;
 *   - "$=expr" is evaluated;
 *   - "$.foo" becomes $prefix .. "foo" .. $suffix;
 *   - keys starting with "$" are renamed the same way.
 *   - "$+x", "$<x", "$>x" (and "$*x" in keys) are merge markers, not variables.
 * - A missing variable becomes nil. In a table row this cuts the row short, like Lua ipairs.
 */
import type { Diagnostics } from '../Diagnostics';
import { deepcopy, getSrc, isPlainObject, tableMerge, type JDict, type SrcRef } from '../util/jtable';
import { evaluateSafe, type VarMap } from './expression';
import type { JournalEntry } from './SlotResolver';
import type { Part } from './PartStore';
import { processTable } from './tableSchema';

/** A sanitized variable (what the game puts in vars["$name"]). */
export interface VariableRecord extends JDict {
  name: string;
  type: string;
  default: number;
  min: number;
  max: number;
  val: number;
}

class VarContext {
  private readonly reported = new Set<string>();
  constructor(readonly diag: Diagnostics) {}
  once(key: string, f: () => void): void {
    if (this.reported.has(key)) return;
    this.reported.add(key);
    f();
  }
}

/** Resolve one "$…" string. Returns [value, changed]. */
function resolveVarString(
  s: unknown,
  vars: VarMap,
  assignEqualsOnly: boolean,
  allowComponentRedirect: boolean,
  ctx: VarContext,
  src: SrcRef | undefined,
): [unknown, boolean] {
  if (typeof s !== 'string' || s.charCodeAt(0) !== 36) return [s, false];
  const second = s.charCodeAt(1);
  if (second === 61) {
    // $=
    const r = evaluateSafe(s, vars);
    if (r.error) ctx.once(`expr:${s}`, () => ctx.diag.error(`Expression failed: ${s} (${r.error})`, src));
    return [r.value, true];
  }
  if (assignEqualsOnly) return [s, false];
  if (allowComponentRedirect && second === 62 && s.charCodeAt(2) === 62) {
    // $>> component redirect: not supported by the viewer yet
    ctx.once(`comp:${s}`, () => ctx.diag.warn(`Component redirect "${s}" is not supported by the viewer; value dropped`, src));
    return [undefined, true];
  }
  if (second === 46) {
    // $.
    const pre = vars['$prefix'];
    const suf = vars['$suffix'];
    return [`${pre ?? ''}${s.slice(2)}${suf ?? ''}`, true];
  }
  if (second !== 43 && second !== 60 && second !== 62 && (allowComponentRedirect || second !== 42)) {
    const val = vars[s];
    if (val === undefined || val === null) {
      ctx.once(`missing:${s}`, () => ctx.diag.error(`Missing variable ${s}`, src));
      return [undefined, true];
    }
    if (isPlainObject(val)) return [val.val, true];
    return [val, true];
  }
  return [s, false];
}

/**
 * Lua `apply`: replace variables in all values (and $-keys) of `data`, recursively, skipping nested
 * `variables` tables.
 */
function apply(data: unknown, vars: VarMap, assignEqualsOnly: boolean, ctx: VarContext, variablesKeysOnly = false): void {
  // entries: [table, processValues]
  const stack: Array<[unknown, boolean]> = [[data, true]];
  while (stack.length) {
    const [d, processValues] = stack.pop()!;
    const src = getSrc(d);
    if (Array.isArray(d)) {
      for (let i = 0; i < d.length; i++) {
        const v = d[i];
        if (processValues && typeof v === 'string') {
          const [nv, changed] = resolveVarString(v, vars, assignEqualsOnly, true, ctx, src);
          if (changed) d[i] = nv;
        } else if (v && typeof v === 'object') stack.push([v, processValues]);
      }
    } else if (isPlainObject(d)) {
      const renames: Array<[string, string]> = [];
      for (const key of Object.keys(d)) {
        if (key.charCodeAt(0) === 36) {
          const [nk, changed] = resolveVarString(key, vars, assignEqualsOnly, false, ctx, src);
          if (changed && nk !== undefined && nk !== null && nk !== key) renames.push([key, String(nk)]);
        }
        const v = d[key];
        if (processValues && typeof v === 'string') {
          const [nv, changed] = resolveVarString(v, vars, assignEqualsOnly, true, ctx, src);
          if (changed) {
            if (nv === undefined || nv === null) delete d[key];
            else d[key] = nv;
          }
        } else if (v && typeof v === 'object') {
          if (key !== 'variables') stack.push([v, processValues]);
          else if (variablesKeysOnly) stack.push([v, false]);
        }
      }
      for (const [oldKey, newKey] of renames) {
        if (d[oldKey] !== undefined) {
          d[newKey] = d[oldKey];
          delete d[oldKey];
        }
      }
    }
  }
}

/** Lua applySlotVars: resolve slot-scope variables against the parent scope, iterating until stable. */
function applySlotVars(slotVarsIn: unknown, parentScope: VarMap): VarMap {
  const slotVars: JDict = isPlainObject(slotVarsIn) ? { ...slotVarsIn } : {};
  if (Object.keys(parentScope).length === 0) return deepcopy(slotVars);
  const vars: VarMap = { ...parentScope };
  const succeed: VarMap = {};
  for (let iter = 0; iter < 400; iter++) {
    let passed = false;
    for (const k of Object.keys(slotVars)) {
      const v = slotVars[k];
      if (typeof v === 'string' && v.charCodeAt(0) === 36) {
        const second = v.charCodeAt(1);
        if (second === 61) {
          const r = evaluateSafe(v, vars);
          if (!r.error) {
            passed = true;
            succeed[k] = r.value;
            vars[k] = r.value;
            delete slotVars[k];
          }
        } else if (second !== 43 && second !== 60 && second !== 62) {
          passed = true;
          delete slotVars[k];
          const val = vars[v];
          if (val !== undefined && val !== null) {
            const resolved = isPlainObject(val) ? val.val : val;
            succeed[k] = resolved;
            vars[k] = resolved;
          }
        }
      } else {
        passed = true;
        succeed[k] = v;
        vars[k] = v;
        delete slotVars[k];
      }
    }
    if (!passed) break;
  }
  return succeed;
}

/** Rows of a part's `variables` table, in order (does not modify the part). */
function partVariableRows(part: JDict, diag: Diagnostics): JDict[] {
  if (!Array.isArray(part.variables)) return [];
  const rows = processTable(deepcopy(part.variables) as unknown[], undefined, diag, `${String(part.partName)}.variables`);
  return rows ? [...rows.values()] : [];
}

/** Lua _sanitizeVars: keep valid "range" variables, pick the user value or default, clamp. */
export function sanitizeVars(list: JDict[], userVars: Record<string, unknown>, diag?: Diagnostics): Record<string, VariableRecord> {
  const out: Record<string, VariableRecord> = {};
  for (const vvIn of list) {
    const vv = { ...vvIn } as VariableRecord;
    const name = String(vv.name);
    if (vv.type !== 'range') {
      diag?.error(`Variable ${name} ignored, unknown type: ${String(vv.type)}`, getSrc(vvIn));
      continue;
    }
    if (typeof vv.min !== 'number' || typeof vv.max !== 'number' || typeof vv.default !== 'number') {
      diag?.error(`Variable ${name} ignored: min, max and default must be numbers`, getSrc(vvIn));
      continue;
    }
    const user = userVars[name];
    let val = typeof user === 'number' ? user : vv.default;
    val = Math.min(Math.max(val, Math.min(vv.min, vv.max)), Math.max(vv.min, vv.max));
    vv.val = val;
    out[name] = vv;
  }
  return out;
}

export interface VariablesResult {
  /** All variables of the vehicle (name -> record with .val), like the game's `vars`. */
  all: Record<string, VariableRecord>;
}

/**
 * getAllVariables + processParts: substitute variables in every part and its slotOptions, in place.
 * Mirrors the game's order: the root first, then the journal walked parent-before-child.
 */
/** Lua tableMergeRecursiveArray: arrays concatenate, dicts merge recursively, scalars overwrite. */
function mergeRecursiveArray(t1: JDict | unknown[], t2: unknown): void {
  if (!t2 || typeof t2 !== 'object') return;
  const target = t1 as Record<string, unknown>;
  const entries = Array.isArray(t2) ? t2.map((v, i) => [String(i), v] as const) : Object.entries(t2);
  for (const [k, v] of entries) {
    const cur = target[k];
    if (v && typeof v === 'object' && cur && typeof cur === 'object') {
      if (Array.isArray(cur) && Array.isArray(v)) cur.push(...v);
      else mergeRecursiveArray(cur as JDict, v);
    } else if (v && typeof v === 'object') {
      target[k] = Array.isArray(v) ? [...v] : (() => {
        const o: JDict = {};
        mergeRecursiveArray(o, v);
        return o;
      })();
    } else target[k] = v;
  }
}

export function processVariables(
  root: Part,
  journal: JournalEntry[],
  journalC: JournalEntry[],
  userVars: Record<string, unknown>,
  diag: Diagnostics,
): VariablesResult {
  const ctx = new VarContext(diag);

  // --- getAllVariables
  const rootList = partVariableRows(root, diag);
  apply(rootList, {}, true, ctx);
  const baseScope: VarMap = sanitizeVars(deepcopy(rootList), userVars, diag);
  baseScope['$components'] = { val: root.components };
  const scopes = new Map<object, VarMap>([[root, baseScope]]);
  const allList: JDict[] = [...rootList];
  const byName = new Map<string, number>();
  for (let i = journal.length - 1; i >= 0; i--) {
    const { parent, part, slot } = journal[i]!;
    const parentScope = scopes.get(parent) ?? baseScope;
    let svars: VarMap = tableMerge({ ...parentScope }, applySlotVars(deepcopy(slot.variables ?? {}), parentScope));
    const list = partVariableRows(part, diag);
    if (list.length) {
      apply(list, svars, true, ctx);
      for (const v of list) {
        if (v.name === undefined) continue;
        const name = String(v.name);
        const idx = byName.get(name);
        if (idx !== undefined) allList[idx] = v;
        else {
          byName.set(name, allList.length);
          allList.push(v);
        }
      }
      svars = tableMerge(svars, sanitizeVars(deepcopy(list), userVars));
    }
    scopes.set(part, svars);
  }
  const all = sanitizeVars(allList, userVars);

  // --- processComponents (pre-order journal)
  const rootComponents: JDict = isPlainObject(root.components) ? root.components : {};
  root.components = rootComponents;
  const compVar = { val: rootComponents };
  const compScopes = new Map<object, VarMap>([[root, { ...all, $components: compVar }]]);
  for (const { parent, part, slot } of journalC) {
    const parentScope = compScopes.get(parent) ?? {};
    const svars: VarMap = tableMerge({ ...parentScope }, applySlotVars(deepcopy(slot.variables ?? {}), parentScope));
    svars['$components'] = compVar;
    compScopes.set(part, svars);
    if (isPlainObject(part.components)) {
      for (const [k, v] of Object.entries(part.components)) {
        if (v && typeof v === 'object') {
          if (!isPlainObject(rootComponents[k]) && !Array.isArray(rootComponents[k])) rootComponents[k] = {};
          apply(v, svars, false, ctx, true);
          mergeRecursiveArray(rootComponents[k] as JDict, v);
        } else rootComponents[k] = v;
      }
      delete part.components;
    }
  }

  // --- processParts
  const vars: VarMap = { ...all, $components: compVar };
  apply(rootComponents, vars, false, ctx);
  delete root.components;
  apply(root, vars, false, ctx);
  root.components = rootComponents;

  const stack = new Map<object, VarMap>([[root, vars]]);
  for (let i = journal.length - 1; i >= 0; i--) {
    const { parent, part, slotOptions, slot } = journal[i]!;
    const parentScope = stack.get(parent) ?? vars;
    const svars = tableMerge({ ...parentScope }, applySlotVars(slot.variables ?? {}, parentScope));
    stack.set(part, svars);
    apply(slotOptions, svars, false, ctx);
    apply(part, svars, false, ctx);
  }
  return { all };
}
