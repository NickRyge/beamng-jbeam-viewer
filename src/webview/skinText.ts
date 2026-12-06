// Text layers in the webview (docs/texture-editor-spec.md): the computer's fonts (listed by the host, each face
// loaded from its own bytes when first used, so "Bahnschrift Bold Condensed" is that face and never a faked bold),
// the text layout shared by drawing and measuring, and keeping a text layer's box in step with its text.
import { matchFace, type FontListEntry } from '../skin/fonts';
import type { SkinDoc, SkinFont, SkinText } from '../skin/project';

/** An installed face as the host lists it (`id`: ask for its bytes with it). */
export type FontEntry = FontListEntry;

/** What a text is drawn with: a canvas font string and stretch; `stand-in`: the font isn't on this computer. */
export interface FontUse {
  css: string;
  stretch: CanvasFontStretch;
  /** the face drawn (family + style), when it isn't the one asked for */
  standIn?: string;
}

/** Why a text layer isn't drawn in its own font. */
export type FontProblem = { kind: 'missing'; font: SkinFont } | { kind: 'style'; font: SkinFont; used: string } | { kind: 'failed'; font: SkinFont; message: string };

const STRETCH: Array<[number, CanvasFontStretch]> = [
  [50, 'ultra-condensed'],
  [62.5, 'extra-condensed'],
  [75, 'condensed'],
  [87.5, 'semi-condensed'],
  [100, 'normal'],
  [112.5, 'semi-expanded'],
  [125, 'expanded'],
  [150, 'extra-expanded'],
  [200, 'ultra-expanded'],
];
const stretchOf = (width: number): CanvasFontStretch => STRETCH.reduce((a, b) => (Math.abs(b[0] - width) < Math.abs(a[0] - width) ? b : a))[1];
const key = (f: { family: string; style: string }) => `${f.family}|${f.style}`.toLowerCase();
/** The stand-in for a font this computer doesn't have: a common font, made bold / italic like the style says. */
const STAND_IN = 'Arial, Helvetica, sans-serif';

/** The fonts of this computer, as far as text layers need them. */
export class SkinFonts {
  /** every installed face (empty until the host's list arrives) */
  faces: FontEntry[] = [];
  listed = false;
  /** loaded faces by family|style: the alias their bytes were registered under, or why not */
  private readonly loaded = new Map<number, { alias: string } | 'loading' | { error: string }>();
  private n = 0;

  constructor(
    /** ask the host for one face's bytes (answered through onData) */
    private readonly request: (id: number) => void,
    /** a face finished loading (or failed): redraw and measure the texts again */
    private readonly onChange: () => void,
  ) {}

  /** Look in the font folders again (main.ts asks the host). */
  onRefresh: () => void = () => {};
  refresh(): void {
    this.onRefresh();
  }

  setList(faces: FontEntry[]): void {
    this.faces = faces;
    this.listed = true;
    this.loaded.clear();
    this.onChange();
  }

  /** The face a font is drawn with: its own, the nearest style of its family, or none (not on this computer). */
  face(font: SkinFont): FontEntry | undefined {
    return matchFace(this.faces, font.family, font.style);
  }

  /** Families, sorted, each with its faces (the font picker). */
  families(): Array<{ family: string; faces: FontEntry[] }> {
    const m = new Map<string, FontEntry[]>();
    for (const f of this.faces) {
      const k = f.family;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(f);
    }
    return [...m.entries()].map(([family, faces]) => ({ family, faces }));
  }

  /**
   * How to draw a font at `px`: undefined while the list or the face is still loading (the text waits). A font the
   * computer doesn't have is drawn in a stand-in.
   */
  use(font: SkinFont, px: number): FontUse | undefined {
    if (!this.listed) return undefined;
    const f = this.face(font);
    if (!f) return this.standIn(font, px);
    const l = this.loaded.get(f.id);
    if (l === undefined) {
      this.load(f);
      return undefined;
    }
    if (l === 'loading') return undefined;
    if ('error' in l) return this.standIn(font, px);
    const v = f.variable;
    // a variable face is registered with its axis ranges: weight and stretch pick the instance; a fixed face is
    // registered as plain normal, so nothing is faked
    const weight = v?.weight ? String(f.weight) : 'normal';
    const css = `${f.italic && v ? 'italic ' : ''}${weight} ${px}px "${l.alias}"`;
    return { css, stretch: v?.width ? stretchOf(f.width) : 'normal', ...(key(f) !== key(font) ? { standIn: `${f.family} ${f.style}` } : {}) };
  }

  private standIn(font: SkinFont, px: number): FontUse {
    const s = font.style;
    const weight = /black|heavy/i.test(s) ? 900 : /semi ?bold|demi/i.test(s) ? 600 : /bold/i.test(s) ? 700 : /light/i.test(s) ? 300 : 400;
    return { css: `${/italic|oblique/i.test(s) ? 'italic ' : ''}${weight} ${px}px ${STAND_IN}`, stretch: /condensed|narrow/i.test(s) ? 'condensed' : 'normal', standIn: 'Arial' };
  }

  /** Why a font isn't drawn as asked (undefined: it is, or it is still loading). */
  problem(font: SkinFont): FontProblem | undefined {
    if (!this.listed) return undefined;
    const f = this.face(font);
    if (!f) return { kind: 'missing', font };
    const l = this.loaded.get(f.id);
    if (l && l !== 'loading' && 'error' in l) return { kind: 'failed', font, message: l.error };
    if (key(f) !== key(font)) return { kind: 'style', font, used: f.style };
    return undefined;
  }

  /** Wait until these fonts are loaded or known to be missing (an export must not leave texts out). */
  async whenReady(fonts: SkinFont[], timeoutMs = 15000): Promise<void> {
    const t0 = performance.now();
    while (fonts.some((f) => this.use(f, 10) === undefined) && performance.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 50));
  }

  private load(f: FontEntry): void {
    this.loaded.set(f.id, 'loading');
    this.request(f.id);
  }

  /** The host's answer to a request: register the face under an alias of its own. */
  async onData(id: number, bytes: Uint8Array | undefined, error?: string): Promise<void> {
    const f = this.faces.find((x) => x.id === id);
    if (!f) return;
    if (!bytes) {
      this.loaded.set(id, { error: error ?? 'not readable' });
      this.onChange();
      return;
    }
    const alias = `skinfont${++this.n}`;
    try {
      const v = f.variable;
      const face = new FontFace(alias, bytes.slice().buffer, {
        ...(v?.weight ? { weight: `${v.weight[0]} ${v.weight[1]}` } : {}),
        ...(v?.width ? { stretch: `${v.width[0]}% ${v.width[1]}%` } : {}),
        ...(f.italic && v ? { style: 'italic' } : {}),
      });
      await face.load();
      document.fonts.add(face);
      this.loaded.set(id, { alias });
    } catch (e) {
      this.loaded.set(id, { error: e instanceof Error ? e.message : String(e) });
    }
    this.onChange();
  }
}

// ---------------------------------------------------------------- layout

/** Font size the box is measured at (the box is proportional to the size, so any size gives the same box). */
const REF = 200;
let measureCtx: CanvasRenderingContext2D | undefined;
const mctx = () => (measureCtx ??= document.createElement('canvas').getContext('2d')!);

/** The lines of a text and their widths at `px` (tracking included between letters, not after the last one). */
export interface TextLines {
  lines: string[];
  widths: number[];
  /** the widest line */
  width: number;
  /** the block's height: one em plus a line step per further line */
  height: number;
  spacing: number;
}

/** Set a canvas up for a text at `px` (font, stretch, tracking). */
export function setTextFont(ctx: CanvasRenderingContext2D, use: FontUse, l: Pick<SkinText, 'tracking'>, px: number): number {
  ctx.font = use.css;
  ctx.fontStretch = use.stretch;
  const spacing = (l.tracking / 1000) * px;
  ctx.letterSpacing = `${spacing}px`;
  ctx.fontKerning = 'normal';
  return spacing;
}

export function layoutText(ctx: CanvasRenderingContext2D, use: FontUse, l: Pick<SkinText, 'text' | 'tracking' | 'leading'>, px: number): TextLines {
  const spacing = setTextFont(ctx, use, l, px);
  const lines = l.text.split('\n');
  const widths = lines.map((t) => (t ? Math.max(0, ctx.measureText(t).width - spacing) : 0));
  return { lines, widths, width: Math.max(0, ...widths), height: px * (1 + (lines.length - 1) * l.leading), spacing };
}

/** The text block's size in UV at the layer's size and width (no box involved), or undefined while its font loads. */
export function naturalBox(l: SkinText, fonts: SkinFonts, aspect: number): { w: number; h: number } | undefined {
  const use = fonts.use(l.font, REF);
  if (!use) return undefined;
  const t = layoutText(mctx(), use, l, REF);
  return { w: ((t.width / REF) * l.size * l.scaleX) / aspect, h: (t.height / REF) * l.size };
}

/**
 * Keep each text layer's box in step (after every change): when the text or its type settings changed, the box
 * follows them (about its centre); when only the box changed (corner or side handles, a mirror fitting it), the
 * size follows the box's height and the width the box's width. A text seen for the first time keeps the box it was
 * saved with (it opens in the same place on a computer without its font). Texts whose font still loads wait.
 */
export class TextBoxes {
  private readonly seen = new Map<string, { key: string; w: number; h: number }>();

  sync(doc: SkinDoc, fonts: SkinFonts): void {
    const aspect = doc.width / doc.height;
    const visit = (ls: SkinDoc['layers']) => {
      for (const l of ls) {
        if (l.type === 'group') visit(l.children);
        else if (l.type === 'text') this.one(l, fonts, aspect);
      }
    };
    visit(doc.layers);
  }

  /** Forget what was seen (a project opened: every text keeps its saved box). */
  reset(): void {
    this.seen.clear();
  }

  private one(l: SkinText, fonts: SkinFonts, aspect: number): void {
    const n = naturalBox(l, fonts, aspect);
    if (!n) return;
    const k = () => JSON.stringify([l.text, l.font, l.size, l.tracking, l.leading, l.scaleX, fonts.use(l.font, REF)?.css]);
    const was = this.seen.get(l.id);
    const eps = 1e-9;
    if (!was && l.box.w > 0 && l.box.h > 0) {
      // first sight: keep the box it came with
    } else if (!was || was.key !== k()) {
      l.box.w = n.w;
      l.box.h = n.h;
    } else if (Math.abs(l.box.w - was.w) > eps || Math.abs(l.box.h - was.h) > eps) {
      if (n.h > 0 && l.box.h > 0) l.size *= l.box.h / n.h;
      const n2 = naturalBox(l, fonts, aspect)!;
      if (n2.w > 0 && l.box.w > 0) l.scaleX *= l.box.w / n2.w;
      l.box.h = n2.h;
    }
    this.seen.set(l.id, { key: k(), w: l.box.w, h: l.box.h });
  }
}

/** Every text layer's font problem (each font once). */
export function fontProblems(doc: SkinDoc, fonts: SkinFonts): FontProblem[] {
  const out = new Map<string, FontProblem>();
  const visit = (ls: SkinDoc['layers']) => {
    for (const l of ls) {
      if (l.type === 'group') visit(l.children);
      else if (l.type === 'text') {
        const p = fonts.problem(l.font);
        if (p) out.set(key(l.font), p);
      }
    }
  };
  visit(doc.layers);
  return [...out.values()];
}
