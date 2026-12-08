// Skin editor relief (2026-12-07): heights -> the skin's normal map. Pure, no DOM (the heights are drawn by the
// webview's SkinRaster.heightField). See docs/texture-editor-spec.md and the game's shadergen decodeNormal.
import { RELIEF_DEPTH } from './project';

/** Relief units the height accumulator holds at full (255): heights add up to this much per direction. */
export const RELIEF_MAX = 4;
/** Accumulator steps per relief unit. */
export const HEIGHT_STEPS = 255 / RELIEF_MAX;

/**
 * Heights (accumulator steps, see heightField: raised and sunk apart) -> normal map bytes (RGBA) for the game:
 * x = +u, green DirectX-style (bright = the surface faces down the image; the game flips it back, shadergen
 * decodeNormal). k = canvas pixels per export pixel: slopes are per export pixel, a relief unit RELIEF_DEPTH
 * pixels high.
 *
 * A step's wall belongs to the layer that makes it: a raised layer's on its higher (inside) pixels, a sunk
 * layer's on its deeper (inside) pixels, so nothing outside an outline ever tilts. Each pixel takes only the
 * differences towards neighbours it stands above (raised) or below (sunk): max(backward, 0) + min(forward, 0).
 */
export function normalBytes(up: ArrayLike<number>, down: ArrayLike<number>, w: number, h: number, k: number, out: Uint8ClampedArray): void {
  const s = (RELIEF_DEPTH * k) / HEIGHT_STEPS;
  const own = (f: ArrayLike<number>, i: number, back: number, fwd: number): number => {
    const v = f[i]!;
    const b = back >= 0 ? v - f[back]! : 0;
    const n = fwd >= 0 ? f[fwd]! - v : 0;
    return Math.max(b, 0) + Math.min(n, 0);
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const l = x > 0 ? i - 1 : -1;
      const r = x < w - 1 ? i + 1 : -1;
      const t = y > 0 ? i - w : -1;
      const b = y < h - 1 ? i + w : -1;
      // the surface is up - down: a sunk layer's walls are those of its depth, turned over
      const gx = (own(up, i, l, r) - own(down, i, l, r)) * s;
      const gy = (own(up, i, t, b) - own(down, i, t, b)) * s;
      const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const o = i * 4;
      out[o] = 127.5 - 127.5 * gx * inv;
      out[o + 1] = 127.5 - 127.5 * gy * inv;
      out[o + 2] = 127.5 + 127.5 * inv;
      out[o + 3] = 255;
    }
  }
}

/**
 * A Gaussian blur of an alpha map (0..255, rows of w), approximated by three box blurs (each O(pixels), whatever
 * the radius); outside the map counts as 0, like a canvas blur over transparency. Used for the relief's bevel.
 */
export function blurAlpha(src: ArrayLike<number>, w: number, h: number, sigma: number): Float32Array {
  let a = Float32Array.from(src as ArrayLike<number>);
  if (!(sigma > 0) || w <= 0 || h <= 0) return a;
  // box widths whose three passes give a Gaussian of this sigma (Kovesi's boxes for Gauss)
  const n = 3;
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  let b = new Float32Array(a.length);
  for (let pass = 0; pass < n; pass++) {
    const r = ((pass < m ? wl : wu) - 1) / 2;
    boxLine(a, b, w, h, r, 1, w);
    boxLine(b, a, h, w, r, w, 1);
  }
  return a;
}

/**
 * One box blur of radius r along lines of `len` samples (stride `step`), `count` lines `next` apart. Past the ends
 * the edge sample repeats: the area drawn may cut a layer (the image border, the redrawn area), and reading
 * transparency there would put a false bevel along the cut.
 */
function boxLine(src: Float32Array, dst: Float32Array, len: number, count: number, r: number, step: number, next: number): void {
  const k = 1 / (2 * r + 1);
  const at = (o: number, i: number): number => src[o + Math.max(0, Math.min(len - 1, i)) * step]!;
  for (let line = 0; line < count; line++) {
    const o = line * next;
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += at(o, i);
    for (let i = 0; i < len; i++) {
      dst[o + i * step] = sum * k;
      sum += at(o, i + r + 1) - at(o, i - r);
    }
  }
}
