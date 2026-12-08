// Skin editor: copy / paste / clear a layer's style (usability pass U3, docs/texture-editor-spec.md). The style is
// what the style pane shows above Placement: the fill (material with its pattern; a picture's tint; a line's
// width), fade, repeat and opacity. Pure functions on plain layers, shared by the webview and the tests.
import type { SkinFade, SkinLayer, SkinLeaf, SkinMaterial, SkinRepeat, SkinText, UV } from './project';
import { drawnBox, type PxBox } from './transform';

/** A copied style. The fade line is kept relative to the source's drawn bounds (0..1 across them). */
export interface LayerStyle {
  /** from the layer that was copied */
  name: string;
  /** a leaf's fill; a group has none (pasting it leaves the fills alone) */
  material?: SkinMaterial;
  /** a picture's tint (pasted onto pictures only) */
  tint?: boolean;
  /** a line's width, fraction of the image height (pasted onto lines only) */
  width?: number;
  /** a text's type settings (pasted onto texts only) */
  text?: Pick<SkinText, 'font' | 'size' | 'tracking' | 'leading' | 'scaleX' | 'align' | 'outline'>;
  opacity: number;
  fade?: { from: UV; to: UV; stops: Array<[number, number]> };
  repeat?: SkinRepeat;
}

const rel = (p: UV, b: PxBox, W: number, H: number): UV => [
  b[2] > b[0] ? (p[0] * W - b[0]) / (b[2] - b[0]) : 0.5,
  b[3] > b[1] ? (p[1] * H - b[1]) / (b[3] - b[1]) : 0.5,
];
const abs = (p: UV, b: PxBox, W: number, H: number): UV => [(b[0] + p[0] * (b[2] - b[0])) / W, (b[1] + p[1] * (b[3] - b[1])) / H];

/** The style of one layer. */
export function copyStyle(l: SkinLayer, W: number, H: number): LayerStyle {
  const s: LayerStyle = { name: l.name, opacity: l.opacity };
  if (l.type !== 'group') {
    s.material = structuredClone(l.material);
    if (l.type === 'image') s.tint = l.tint;
    if (l.type === 'shape' && l.kind === 'line' && l.width !== undefined) s.width = l.width;
    if (l.type === 'text') s.text = structuredClone({ font: l.font, size: l.size, tracking: l.tracking, leading: l.leading, scaleX: l.scaleX, align: l.align, outline: l.outline });
  }
  if (l.repeat) s.repeat = structuredClone(l.repeat);
  const b = drawnBox(l, W, H);
  if (l.fade && b) s.fade = { from: rel(l.fade.from, b, W, H), to: rel(l.fade.to, b, W, H), stops: structuredClone(l.fade.stops) };
  return s;
}

/** Every leaf a fill reaches: the layer itself, or every layer inside a group. */
function leaves(l: SkinLayer, out: SkinLeaf[] = []): SkinLeaf[] {
  if (l.type === 'group') l.children.forEach((c) => leaves(c, out));
  else out.push(l);
  return out;
}

/**
 * Put a copied style on a layer. A group takes the fade, repeat and opacity itself and gives the fill to every
 * layer inside (as the group's Fill section does). The fade lands at the same place across the target's own
 * bounds; the repeat keeps its step and count. Effects the style doesn't have are taken off.
 */
export function pasteStyle(l: SkinLayer, s: LayerStyle, W: number, H: number): void {
  if (s.material) {
    for (const leaf of leaves(l)) {
      leaf.material = structuredClone(s.material);
      if (leaf.type === 'image' && s.tint !== undefined) leaf.tint = s.tint;
      if (leaf.type === 'shape' && leaf.kind === 'line' && s.width !== undefined) leaf.width = s.width;
      if (leaf.type === 'text' && s.text) {
        const { outline, ...rest } = structuredClone(s.text);
        Object.assign(leaf, rest);
        if (outline) leaf.outline = outline;
        else delete leaf.outline;
      }
    }
  }
  l.opacity = s.opacity;
  if (s.repeat) l.repeat = structuredClone(s.repeat);
  else delete l.repeat;
  // the fade after the repeat: it spans the copies
  const b = drawnBox(l, W, H);
  if (s.fade && b) l.fade = { from: abs(s.fade.from, b, W, H), to: abs(s.fade.to, b, W, H), stops: structuredClone(s.fade.stops) } satisfies SkinFade;
  else delete l.fade;
}

/**
 * Take the effects off: fade, repeat, opacity back to 100 %, and the pattern and relief of the fill (on a group: of every
 * layer inside, like its Fill section; their own fades and repeats stay). Colour, metal and rough stay.
 */
export function clearStyle(l: SkinLayer): void {
  l.opacity = 1;
  delete l.fade;
  delete l.repeat;
  for (const leaf of leaves(l)) {
    delete leaf.material.pattern;
    delete leaf.material.relief;
  }
}
