// Pattern tiles for the skin editor (docs/texture-editor-spec.md section 2): built-in tiles, stretching a tile
// to its full range, and the value a pattern paints per map. Pure: the rasterizer and tests share it.
import type { BuiltinTile, SkinMap } from './project';

/** 0..1 -> 0..255 */
const byte = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);

/** A pattern tile: w×h values 0..1, row by row. */
export interface Tile {
  w: number;
  h: number;
  v: Float32Array;
}

/** The built-in tiles (drawn here, no files): small enough to stay crisp at film scale. */
export function builtinTile(name: BuiltinTile): Tile {
  const make = (w: number, h: number, f: (x: number, y: number) => number): Tile => {
    const v = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) v[y * w + x] = Math.min(1, Math.max(0, f(x, y)));
    return { w, h, v };
  };
  switch (name) {
    case 'prism':
      // a lattice of small diamonds with bright facet edges, like micro-prismatic reflective film
      return make(10, 10, (x, y) => {
        const dx = Math.abs(x + 0.5 - 5);
        const dy = Math.abs(y + 0.5 - 5);
        const d = dx + dy;
        return d > 4 ? 1 : 0.15 + 0.2 * (d / 4);
      });
    case 'dots':
      return make(8, 8, (x, y) => (Math.hypot(x + 0.5 - 4, y + 0.5 - 4) < 2.6 ? 1 : 0));
    case 'lines':
      return make(8, 8, (x, y) => ((x + y) % 8 < 3 ? 1 : 0));
    case 'noise': {
      // deterministic value noise (the same every time, so exports match)
      let s = 12345;
      const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      const v = Array.from({ length: 64 * 64 }, rnd);
      return make(64, 64, (x, y) => v[y * 64 + x]!);
    }
  }
}

/** Stretch a tile's darkest..brightest values to 0..1 (a flat tile stays as it is). */
export function normalizeTile(t: Tile): Tile {
  let lo = 1;
  let hi = 0;
  for (const x of t.v) {
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  if (hi - lo < 1e-6) return t;
  return { w: t.w, h: t.h, v: t.v.map((x) => (x - lo) / (hi - lo)) };
}

/** The value a pattern paints at tile value `x`: base + (to - base) * x, per channel, as bytes. */
export function mixBytes(base: { color: string; metallic: number; roughness: number }, to: { color: string; metallic: number; roughness: number }, map: SkinMap, x: number): [number, number, number] {
  if (map === 'color') {
    const a = hexBytes(base.color);
    const b = hexBytes(to.color);
    return [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * x)) as [number, number, number];
  }
  const key = map === 'metallic' ? 'metallic' : 'roughness';
  const v = byte(base[key] + (to[key] - base[key]) * x);
  return [v, v, v];
}

const hexBytes = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
