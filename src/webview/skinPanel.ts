// Skin editor side panel (docs/texture-editor-spec.md section 3): the layers list (top layer first) and the
// fill of the selection, or of new shapes when nothing is selected. Edits go through the tool host (undo).
import { effectiveFlags, findLayer, type SkinDoc, type SkinLayer, type SkinMaterial } from '../skin/project';
import type { SkinTools, ToolHost } from './skinTools';

const $ = <T extends HTMLElement>(root: HTMLElement, sel: string) => root.querySelector<T>(sel)!;

export class SkinPanel {
  private readonly list: HTMLElement;
  private readonly fill: { color: HTMLInputElement; metal: HTMLInputElement; rough: HTMLInputElement; width: HTMLInputElement; label: HTMLElement };
  /** material and line width (pixels of the export height) for new shapes */
  defaults: SkinMaterial = { color: '#000714', metallic: 0.08, roughness: 0.48 };
  lineWidthPx = 16;
  private renaming: string | undefined;

  constructor(
    private readonly root: HTMLElement,
    private readonly tools: SkinTools,
    private readonly host: ToolHost,
  ) {
    this.list = $(root, '#layerList');
    this.fill = {
      color: $(root, '#fillColor'),
      metal: $(root, '#fillMetal'),
      rough: $(root, '#fillRough'),
      width: $(root, '#fillWidth'),
      label: $(root, '#fillLabel'),
    };
    $(root, '#layerUp').addEventListener('click', () => this.restack(1));
    $(root, '#layerDown').addEventListener('click', () => this.restack(-1));
    $(root, '#layerDup').addEventListener('click', () => this.tools.duplicateSelection());
    $(root, '#layerDel').addEventListener('click', () => this.tools.deleteSelection());
    // fill: one undo step per drag of a slider / per colour pick
    for (const el of [this.fill.color, this.fill.metal, this.fill.rough, this.fill.width]) {
      el.addEventListener('input', () => this.applyFill(false));
      el.addEventListener('change', () => this.applyFill(true));
    }
  }

  /** The shapes the fill edits: every selected shape, and the shapes inside selected groups. */
  private filled(doc: SkinDoc): SkinLayer[] {
    const out: SkinLayer[] = [];
    const add = (l: SkinLayer) => (l.type === 'group' ? l.children.forEach(add) : out.push(l));
    for (const l of this.tools.editable(doc)) add(l);
    return out;
  }

  private applyFill(done: boolean): void {
    const mat: SkinMaterial = { color: this.fill.color.value, metallic: Number(this.fill.metal.value) / 100, roughness: Number(this.fill.rough.value) / 100 };
    const widthPx = Math.max(1, Number(this.fill.width.value) || 1);
    // the last fill used is also the fill for the next new shape
    this.defaults = mat;
    this.lineWidthPx = widthPx;
    const doc = this.host.doc();
    if (!doc || !this.filled(doc).length) return;
    if (!done) {
      this.host.live((d) => {
        for (const l of this.filled(d)) {
          if (l.type !== 'shape') continue;
          l.material = { ...mat };
          if (l.kind === 'line') l.width = widthPx / d.height;
        }
      });
    } else this.host.endLive(true);
  }

  /** Raise (+1) or lower (-1) each selected layer within its own list. */
  private restack(dir: 1 | -1): void {
    const doc = this.host.doc();
    if (!doc || !this.tools.selection.length) return;
    this.host.edit((d) => {
      const ids = dir > 0 ? [...this.tools.selection].reverse() : this.tools.selection;
      for (const id of ids) {
        const f = findLayer(d, id);
        if (!f) continue;
        const to = f.index + dir;
        if (to < 0 || to >= f.list.length) continue;
        [f.list[f.index], f.list[to]] = [f.list[to]!, f.list[f.index]!];
      }
    });
  }

  /** Rebuild the list and the fill fields from the document and the selection. */
  render(): void {
    const doc = this.host.doc();
    this.list.replaceChildren();
    if (!doc) return;
    const rows: HTMLElement[] = [];
    const addRows = (layers: SkinLayer[], depth: number) => {
      for (let i = layers.length - 1; i >= 0; i--) {
        const l = layers[i]!;
        rows.push(this.row(doc, l, depth));
        if (l.type === 'group' && l.open) addRows(l.children, depth + 1);
      }
    };
    addRows(doc.layers, 0);
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = 'No layers yet: pick Rect, Ellipse, Polygon or Line and draw on the skin.';
      rows.push(empty);
    }
    this.list.replaceChildren(...rows);
    // the fill shows the first selected shape, else the defaults for new shapes
    const first = this.filled(doc).find((l) => l.type === 'shape');
    const m = first?.type === 'shape' ? first.material : this.defaults;
    this.fill.label.textContent = first ? `Fill (${this.tools.selection.length} selected)` : 'Fill for new shapes';
    this.fill.color.value = m.color;
    this.fill.metal.value = String(Math.round(m.metallic * 100));
    this.fill.rough.value = String(Math.round(m.roughness * 100));
    const line = first?.type === 'shape' && first.kind === 'line' ? first : undefined;
    this.fill.width.value = String(line ? Math.round((line.width ?? 0) * doc.height) : this.lineWidthPx);
  }

  private row(doc: SkinDoc, l: SkinLayer, depth: number): HTMLElement {
    const r = document.createElement('div');
    r.className = 'lrow';
    r.dataset.id = l.id;
    if (this.tools.selection.includes(l.id)) r.classList.add('sel');
    if (!effectiveFlags(doc, l.id).visible) r.classList.add('hidden');
    r.style.paddingLeft = `${4 + depth * 14}px`;
    const toggle = (cls: string, on: boolean, title: string, text: string, flip: (x: SkinLayer) => void) => {
      const b = document.createElement('span');
      b.className = `ltog ${cls}${on ? ' on' : ''}`;
      b.title = title;
      b.textContent = text;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.host.edit((d) => {
          const f = findLayer(d, l.id);
          if (f) flip(f.layer);
        });
      });
      return b;
    };
    r.append(
      toggle('eye', l.visible, 'Show / hide', l.visible ? '👁' : '–', (x) => (x.visible = !x.visible)),
      toggle('lock', l.locked, "Lock (can't be selected on the canvas)", l.locked ? '🔒' : '·', (x) => (x.locked = !x.locked)),
    );
    if (this.renaming === l.id) {
      const input = document.createElement('input');
      input.type = 'text';
      input.value = l.name;
      input.className = 'lname';
      const finish = (keep: boolean) => {
        if (this.renaming !== l.id) return;
        this.renaming = undefined;
        const name = input.value.trim();
        if (keep && name && name !== l.name) {
          this.host.edit((d) => {
            const f = findLayer(d, l.id);
            if (f) f.layer.name = name;
          });
        } else this.render();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
        e.stopPropagation();
      });
      input.addEventListener('blur', () => finish(true));
      r.append(input);
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
    } else {
      const name = document.createElement('span');
      name.className = 'lname';
      name.textContent = `${l.type === 'group' ? '▸ ' : ''}${l.name}`;
      name.title = 'Double-click to rename';
      name.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.renaming = l.id;
        this.render();
      });
      r.append(name);
    }
    r.addEventListener('click', (e) => {
      const sel = this.tools.selection;
      this.tools.select(e.shiftKey ? (sel.includes(l.id) ? sel.filter((id) => id !== l.id) : [...sel, l.id]) : [l.id]);
    });
    return r;
  }
}
