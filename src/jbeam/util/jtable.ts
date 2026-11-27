/**
 * Helpers that mimic Lua table semantics on parsed jbeam values, and carry source positions
 * through the game's many deep copies.
 */

/** Where a jbeam row / object came from. Attached to arrays and objects under the SRC symbol. */
export interface SrcRef {
  vpath: string;
  /** 0-based */
  line: number;
  col: number;
}

export const SRC: unique symbol = Symbol('jbeamSrc');

type WithSrc = { [SRC]?: SrcRef };

export function getSrc(v: unknown): SrcRef | undefined {
  return v && typeof v === 'object' ? (v as WithSrc)[SRC] : undefined;
}

export function setSrc(v: object, src: SrcRef): void {
  Object.defineProperty(v, SRC, { value: src, enumerable: false, configurable: true, writable: true });
}

export type JDict = { [k: string]: unknown };

export function isPlainObject(v: unknown): v is JDict {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Lua `tableIsDict`: `next(t) ~= 1`. A non-empty array is a list; an empty array or object counts as a dict.
 * (Parsed JSON arrays always start at index 1 in Lua.)
 */
export function isDict(v: unknown): boolean {
  if (Array.isArray(v)) return v.length === 0;
  return isPlainObject(v);
}

/** Deep copy that keeps SRC tags (structuredClone would drop them). */
export function deepcopy<T>(v: T): T {
  if (Array.isArray(v)) {
    const out = v.map((x) => deepcopy(x));
    const s = getSrc(v);
    if (s) setSrc(out, s);
    return out as T;
  }
  if (isPlainObject(v)) {
    const out: JDict = {};
    for (const k of Object.keys(v)) out[k] = deepcopy(v[k]);
    const s = getSrc(v);
    if (s) setSrc(out, s);
    return out as T;
  }
  return v;
}

/** Lua `tableMerge`: shallow copy of src's keys into dst. */
export function tableMerge<T extends JDict>(dst: T, src: JDict | undefined): T {
  if (src) for (const k of Object.keys(src)) (dst as JDict)[k] = src[k];
  return dst;
}

/** Lua `sign`: -1, 0 or 1. */
export function luaSign(x: number): number {
  return x > 0 ? 1 : x < 0 ? -1 : 0;
}
