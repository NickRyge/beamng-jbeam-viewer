// Skin editor layers dock (docs/texture-editor-spec.md section 3, usability pass U2): the layers list (top layer
// first; groups fold, rows drag to reorder or nest, Background at the bottom) and under it the style pane of the
// selection (fill, pattern, fade, repeat, opacity, placement), like Figma's right panel: selecting never moves
// the list; the pane folds from its header and stays as it was left. Effects show as lines under each layer
// (like Photoshop's fx lines); right-click a row for its menu (it does not select the layer).
// Edits go through the tool host (undo). New shapes take the last fill used.
import { BUILTIN_PRESETS, clipGroupOf, clipLabel, hasSubpart, withClipParts, effectiveFlags, findLayer, formatStops, linkedMirror, mirrorOf, moveLayers, outermost, walkLayers, parseStops, type DropPlace, type SkinDoc, type SkinImage, type SkinLayer, type SkinLeaf, type SkinMaterial, type SkinPattern, type SkinPreset, type SkinRelief, type SkinText } from '../skin/project';
import { boxCentre, extentBox, layerBox, layersBox, placement, setPlacement, translateLayer } from '../skin/transform';
import type { SkinTools, ToolHost } from './skinTools';
import { matchFace } from '../skin/fonts';
import { FontPicker } from './fontPicker';

/** 0..1 -> a slider value in % with 0.1 steps (fine enough to hit every byte level of an exported map). */
const pct = (v: number) => Math.round(v * 1000) / 10;

const $ = <T extends HTMLElement>(root: HTMLElement, sel: string) => root.querySelector<T>(sel)!;

/** local storage key of the style pane (height, folded) */
const PANE_KEY = 'beamngViewer.stylePane';
/** smallest style pane height (px) */
const PANE_MIN = 90;

export class SkinPanel {
  private readonly list: HTMLElement;
  private readonly fill: { color: HTMLInputElement; metal: HTMLInputElement; rough: HTMLInputElement; width: HTMLInputElement; label: HTMLElement };
  /** material and line width (pixels of the export height) for new shapes */
  defaults: SkinMaterial = { color: '#000714', metallic: 0.08, roughness: 0.48 };
  lineWidthPx = 16;
  private renaming: string | undefined;
  /** A pressed row (drag starts past a few pixels), and the drop it would make now. */
  private press: { id: string; x: number; y: number; dragging: boolean; drop?: { target?: string; place: DropPlace } } | undefined;
  /** The click after a drag is not a selection click. */
  private swallowClick = false;
  private readonly image: { box: HTMLElement; tint: HTMLInputElement; info: HTMLElement };
  private readonly fade: { box: HTMLElement; on: HTMLInputElement; stops: HTMLInputElement };
  private readonly rep: { box: HTMLElement; on: HTMLInputElement; count: HTMLInputElement; x: HTMLInputElement; y: HTMLInputElement };
  private readonly pat: { select: HTMLSelectElement; box: HTMLElement; size: HTMLInputElement; rot: HTMLInputElement; norm: HTMLInputElement; color: HTMLInputElement; metal: HTMLInputElement; rough: HTMLInputElement };
  private readonly preset: { select: HTMLSelectElement; name: HTMLInputElement; del: HTMLButtonElement };
  /** the last tile picked, for the pattern switch */
  private lastTile = 'builtin:prism';
  /** Built-in + saved presets, as listed. */
  private presets: SkinPreset[] = [...BUILTIN_PRESETS];
  /** Save / delete / use a preset: main.ts talks to the host (and brings a preset's picture tile into the project). */
  onSavePreset: (name: string, material: SkinMaterial) => void = () => {};
  onDeletePreset: (name: string) => void = () => {};
  onUsePreset: (preset: SkinPreset) => void = (p) => this.useMaterial(p.material);
  /** "picture: paste / file" picked in the pattern list: main.ts gets the picture, then calls usePatternTile. */
  onPatternPicture: (via: 'paste' | 'file') => void = () => {};
  /** Mirror the selection to the other side of the car (main.ts: it needs the 3D model). */
  onMirror: () => void = () => {};
  /** Why a linked mirror couldn't follow its original the last time (main.ts), if it couldn't. */
  mirrorTrouble: (id: string) => string | undefined = () => undefined;
  /** The car's skin parts (draw on one part, item 5); hidden meshes left out. */
  skinParts: () => string[] = () => [];
  /** Mesh subpart: start (or end, when it is the one being brushed) brushing a part's triangles of a clipped group. */
  onSubpart: (group: string, part: string) => void = () => undefined;
  /** The group and part whose subpart is being brushed now, if any. */
  subpartActive: () => { group: string; part: string; mode: 'brush' | 'lasso' } | undefined = () => undefined;
  /** Subpart mode: brush or lasso (B / L). */
  onSubpartMode: (mode: 'brush' | 'lasso') => void = () => undefined;
  /** Hovering a part in the clip list outlines it on the flat skin (undefined: off). */
  onShowPart: (part: string | undefined) => void = () => undefined;
  /** While the panel draws itself: the selection includes linked mirrors (shown, but their style can't be changed). */
  private viewing = false;
  private readonly mir: { box: HTMLElement; linked: HTMLInputElement; linkRow: HTMLElement; of: HTMLElement; note: HTMLElement; reads: HTMLSelectElement; readsRow: HTMLElement; go: HTMLButtonElement };
  /** The layer the Mirror section's "Select ..." button goes to. */
  private mirGoTo: string | undefined;
  /** Whether an image layer's picture is missing (not found when the project was opened). */
  pictureMissing: (file: string) => boolean = () => false;
  private readonly place: { box: HTMLElement; label: HTMLElement; x: HTMLInputElement; y: HTMLInputElement; w: HTMLInputElement; h: HTMLInputElement; rot: HTMLInputElement; opacity: HTMLInputElement; opacityVal: HTMLElement };
  /** The style pane under the list (header: what it shows; click it to fold). */
  private readonly card: { box: HTMLElement; title: HTMLElement; note: HTMLElement; swatch: HTMLElement; patOn: HTMLInputElement; patSec: HTMLElement; widthRow: HTMLElement };
  private readonly menu: HTMLElement;
  /** The Background row is selected (no layer is). */
  private bgSelected = false;
  /** set by a click on the Background row, so the selection change it makes does not unselect it again */
  private bgArm = false;
  private selKey = '';
  /** The style pane is folded to its header; it stays so (also across sessions) until opened again. */
  private cardClosed = false;
  /** folded style sections (by data-sec), for the session */
  private readonly folded = new Set<string>();
  /** a section to scroll into view after the next render (an effect line was clicked) */
  private focusSec: string | undefined;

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
    this.place = {
      box: $(root, '#skinPlace'),
      label: $(root, '#placeLabel'),
      x: $(root, '#propX'),
      y: $(root, '#propY'),
      w: $(root, '#propW'),
      h: $(root, '#propH'),
      rot: $(root, '#propRot'),
      opacity: $(root, '#propOpacity'),
      opacityVal: $(root, '#propOpacityVal'),
    };
    this.image = { box: $(root, '#skinImage'), tint: $(root, '#imgTint'), info: $(root, '#imgInfo') };
    this.card = {
      box: $(root, '#styleCard'),
      title: $(root, '#styleTitle'),
      note: $(root, '#styleNote'),
      swatch: $(root, '#styleSwatch'),
      patOn: $(root, '#patOn'),
      patSec: $(root, '#secPattern'),
      widthRow: $<HTMLElement>(root, '#fillWidth').parentElement!,
    };
    this.menu = document.getElementById('layerMenu') ?? document.body.appendChild(document.createElement('div'));
    this.mir = {
      box: $(root, '#secMirror'),
      linked: $(root, '#mirLinked'),
      linkRow: $(root, '#mirLinkRow'),
      of: $(root, '#mirOf'),
      note: $(root, '#mirNote'),
      reads: $(root, '#mirReads'),
      readsRow: $(root, '#mirReadsRow'),
      go: $(root, '#mirGo'),
    };
    // the mirror's link and picture switch (main.ts redoes a linked mirror after the edit)
    const mirrorEdit = (fn: (m: NonNullable<SkinLayer['mirror']>) => void) => {
      const doc = this.host.doc();
      const id = doc && this.mirrorShown(doc)?.id;
      if (!id) return;
      this.host.edit((d) => {
        const m = findLayer(d, id)?.layer.mirror;
        if (m) fn(m);
      });
    };
    this.mir.linked.addEventListener('change', () => mirrorEdit((m) => (m.linked = this.mir.linked.checked)));
    this.mir.reads.addEventListener('change', () =>
      mirrorEdit((m) => {
        if (this.mir.reads.value === 'mirrored') m.mirrored = true;
        else delete m.mirrored;
      }),
    );
    this.mir.go.addEventListener('click', () => this.mirGoTo && this.tools.select([this.mirGoTo]));
    // draw on parts: the selected group's clip (a part added from the list, or taken off with its ×)
    const clipAdd = $<HTMLSelectElement>(root, '#clipAdd');
    clipAdd.addEventListener('change', () => {
      const part = clipAdd.value;
      clipAdd.value = '';
      if (part) this.setClipParts((parts) => (parts.includes(part) ? parts : [...parts, part]));
    });
    $(root, '#clipParts').addEventListener('mouseleave', () => this.onShowPart(undefined));
    // the whole pane header folds / opens the pane (the button in it is only the visible arrow)
    $(root, '#styleCard .ch').addEventListener('click', () => this.setCardClosed(!this.cardClosed));
    this.loadPane();
    this.paneDivider($(root, '#paneSplit'));
    // section headers fold their section (the on/off switch in a header does not)
    for (const sec of root.querySelectorAll<HTMLElement>('#styleCard .ssec[data-sec]')) {
      sec.querySelector('.sh')?.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('input')) return;
        const k = sec.dataset.sec!;
        if (this.folded.has(k)) this.folded.delete(k);
        else this.folded.add(k);
        this.renderFolds();
      });
    }
    // pattern on: the tile shown last (or prism film); off: none
    this.card.patOn.addEventListener('change', () => {
      const on = this.card.patOn.checked;
      const tiles = [...this.pat.select.options].map((o) => o.value).filter((v) => v && v !== 'paste' && v !== 'file');
      this.pat.select.value = on ? (tiles.includes(this.lastTile) ? this.lastTile : 'builtin:prism') : '';
      this.applyFill(true, true);
      this.render();
    });
    // the Background swatches follow the colour while it is dragged
    document.getElementById('skinColor')?.addEventListener('input', () => this.paintBgSwatches());
    // the row menu closes on a press elsewhere, Esc, or a scroll of the list
    window.addEventListener('pointerdown', (e) => !this.menu.contains(e.target as Node) && this.closeMenu(), true);
    window.addEventListener('keydown', (e) => e.key === 'Escape' && this.closeMenu(), true);
    window.addEventListener('blur', () => this.closeMenu());
    this.fade = { box: $(root, '#skinFade'), on: $(root, '#fadeOn'), stops: $(root, '#fadeStops') };
    this.rep = { box: $(root, '#skinRepeat'), on: $(root, '#repOn'), count: $(root, '#repCount'), x: $(root, '#repX'), y: $(root, '#repY') };
    this.rep.on.addEventListener('change', () => this.toggleRepeat(this.rep.on.checked));
    for (const el of [this.rep.count, this.rep.x, this.rep.y]) el.addEventListener('change', () => this.applyRepeat());
    this.fade.on.addEventListener('change', () => this.toggleFade(this.fade.on.checked));
    this.fade.stops.addEventListener('change', () => this.applyStops());
    this.fade.stops.addEventListener('keydown', (e) => e.key === 'Enter' && this.applyStops());
    $(root, '#fadeFlip').addEventListener('click', () =>
      this.host.edit((d) =>
        this.sel(d).forEach((l) => {
          if (l.fade) [l.fade.from, l.fade.to] = [l.fade.to, l.fade.from];
        }),
      ),
    );
    this.preset = { select: $(root, '#presetSelect'), name: $(root, '#presetName'), del: $(root, '#presetDel') };
    this.preset.select.addEventListener('change', () => {
      const p = this.presets.find((x) => x.name === this.preset.select.value);
      this.preset.del.disabled = !p || !!p.builtin;
      if (!p) return;
      if (!p.builtin) this.preset.name.value = p.name;
      this.onUsePreset(p);
    });
    this.preset.name.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') this.savePreset();
    });
    $(root, '#presetSave').addEventListener('click', () => this.savePreset());
    this.preset.del.addEventListener('click', () => {
      const p = this.presets.find((x) => x.name === this.preset.select.value);
      if (p && !p.builtin) this.onDeletePreset(p.name);
    });
    this.pat = {
      select: $(root, '#fillPattern'),
      box: $(root, '#patternProps'),
      size: $(root, '#patSize'),
      rot: $(root, '#patRot'),
      norm: $(root, '#patNorm'),
      color: $(root, '#patColor'),
      metal: $(root, '#patMetal'),
      rough: $(root, '#patRough'),
    };
    this.pat.select.addEventListener('change', () => {
      const v = this.pat.select.value;
      if (v === 'paste' || v === 'file') {
        this.render(); // back to the current tile until the picture arrives
        this.onPatternPicture(v);
        return;
      }
      this.applyFill(true, true);
    });
    for (const el of [this.pat.size, this.pat.rot, this.pat.norm, this.pat.color, this.pat.metal, this.pat.rough]) {
      el.addEventListener('input', () => this.applyFill(false));
      el.addEventListener('change', () => this.applyFill(true));
    }
    this.wireRelief();
    this.wireText();
    this.image.tint.addEventListener('change', () => {
      const tint = this.image.tint.checked;
      this.host.edit((d) => this.images(d).forEach((l) => (l.tint = tint)));
    });
    // back to the picture's own proportions (keeps the height and the centre)
    $(root, '#imgAspect').addEventListener('click', () =>
      this.host.edit((d) => this.images(d).forEach((l) => (l.box.w = (l.box.h * d.height * l.size[0]) / l.size[1] / d.width))),
    );
    for (const key of ['x', 'y', 'w', 'h', 'rot'] as const) this.place[key].addEventListener('change', () => this.applyPlacement(key));
    this.place.opacity.addEventListener('input', () => this.applyOpacity(false));
    this.place.opacity.addEventListener('change', () => this.applyOpacity(true));
    // the style (U3): buttons in the pane header (a click there must not fold the pane) and under Placement
    const act = (sel: string, fn: () => void) =>
      $(root, sel).addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
    act('#styleCopy', () => this.tools.copyStyleOfSelection());
    act('#stylePaste', () => this.tools.pasteStyleOnSelection());
    act('#styleClear', () => this.tools.clearStyleOfSelection());
    act('#placeFlipH', () => this.tools.flipSelection('h'));
    act('#placeFlipV', () => this.tools.flipSelection('v'));
    $(root, '#layerUp').addEventListener('click', () => this.restack(1));
    $(root, '#layerDown').addEventListener('click', () => this.restack(-1));
    $(root, '#layerDup').addEventListener('click', () => this.tools.duplicateSelection());
    $(root, '#layerDel').addEventListener('click', () => this.tools.deleteSelection());
    $(root, '#layerGroup').addEventListener('click', () => this.tools.groupSelection());
    $(root, '#layerUngroup').addEventListener('click', () => this.tools.ungroupSelection());
    window.addEventListener('pointermove', (e) => this.dragMove(e));
    window.addEventListener('pointerup', () => this.dragEnd());
    // fill: one undo step per drag of a slider / per colour pick
    for (const el of [this.fill.color, this.fill.metal, this.fill.rough, this.fill.width]) {
      el.addEventListener('input', () => this.applyFill(false));
      el.addEventListener('change', () => this.applyFill(true));
    }
  }

  /** The shapes the fill edits: every selected shape, and the shapes inside selected groups. */
  private filled(doc: SkinDoc): SkinLeaf[] {
    const out: SkinLeaf[] = [];
    const add = (l: SkinLayer) => (l.type === 'group' ? l.children.forEach(add) : out.push(l));
    for (const l of this.sel(doc)) add(l);
    return out;
  }

  // ---------------------------------------------------------------- relief (2026-12-07)

  private rel!: { sec: HTMLElement; on: HTMLInputElement; source: HTMLSelectElement; tileBox: HTMLElement; tile: HTMLSelectElement; size: HTMLInputElement; rot: HTMLInputElement; norm: HTMLInputElement; height: HTMLInputElement; heightVal: HTMLElement; edge: HTMLInputElement; edgeVal: HTMLElement };
  /** A picture asked for (paste / file) goes to the relief's tile, not the fill pattern. */
  private pictureForRelief = false;

  private wireRelief(): void {
    const root = this.root;
    this.rel = {
      sec: $(root, '#secRelief'),
      on: $(root, '#relOn'),
      source: $(root, '#relSource'),
      tileBox: $(root, '#relTileProps'),
      tile: $(root, '#relTile'),
      size: $(root, '#relTileSize'),
      rot: $(root, '#relTileRot'),
      norm: $(root, '#relTileNorm'),
      height: $(root, '#relHeight'),
      heightVal: $(root, '#relHeightVal'),
      edge: $(root, '#relEdge'),
      edgeVal: $(root, '#relEdgeVal'),
    };
    const r = this.rel;
    r.on.addEventListener('change', () => {
      const on = r.on.checked;
      this.host.edit((d) =>
        this.filled(d).forEach((l) => {
          if (on) l.material.relief ??= this.reliefFromFields() ?? { source: 'shape', height: 0.5, edge: 3 };
          else delete l.material.relief;
        }),
      );
    });
    r.tile.addEventListener('change', () => {
      const v = r.tile.value;
      if (v === 'paste' || v === 'file') {
        this.render(); // back to the current tile until the picture arrives
        this.pictureForRelief = true;
        this.onPatternPicture(v);
        return;
      }
      this.applyRelief(true, true);
    });
    r.source.addEventListener('change', () => this.applyRelief(true, true));
    for (const el of [r.size, r.rot, r.norm, r.height, r.edge]) {
      el.addEventListener('input', () => this.applyRelief(false));
      el.addEventListener('change', () => this.applyRelief(true));
    }
  }

  /** The relief the fields describe (undefined: the section is off). */
  private reliefFromFields(): SkinRelief | undefined {
    const r = this.rel;
    if (!r.on.checked) return undefined;
    const source = r.source.value as SkinRelief['source'];
    const out: SkinRelief = { source, height: Math.max(-1, Math.min(1, Number(r.height.value) / 100)), edge: Math.max(0, Number(r.edge.value) || 0) };
    const tile = r.tile.value;
    if (source === 'tile' && tile && tile !== 'paste' && tile !== 'file')
      out.tile = { tile, size: Math.max(0.5, Number(r.size.value) || 10), rotation: ((Number(r.rot.value) || 0) * Math.PI) / 180, normalize: r.norm.checked };
    return out;
  }

  /** The relief fields onto every filled layer (live while a slider moves; one undo step per change). */
  private applyRelief(done: boolean, once = false): void {
    const relief = this.reliefFromFields();
    const doc = this.host.doc();
    if (!relief || !doc || !this.filled(doc).length) return;
    const put = (d: SkinDoc) => this.filled(d).forEach((l) => (l.material.relief = structuredClone(relief)));
    if (once) return this.host.edit(put);
    this.host.live(put);
    if (done) this.host.endLive(true);
  }

  /** The Relief section from the first filled layer. */
  private renderRelief(first: SkinLeaf | undefined): void {
    const r = this.rel;
    const rel = first?.material.relief;
    r.sec.style.display = first ? '' : 'none';
    r.on.checked = !!rel;
    r.sec.classList.toggle('off', !rel);
    if (!rel) return;
    const keep = (el: HTMLInputElement, v: string) => document.activeElement !== el && (el.value = v);
    r.source.value = rel.source;
    r.tileBox.classList.toggle('on', rel.source === 'tile');
    if (rel.tile) {
      if (!rel.tile.tile.startsWith('builtin:') && ![...r.tile.options].some((o) => o.value === rel.tile!.tile)) {
        const o = document.createElement('option');
        o.value = o.textContent = rel.tile.tile;
        r.tile.insertBefore(o, r.tile.querySelector('option[value="paste"]'));
      }
      r.tile.value = rel.tile.tile;
      keep(r.size, String(rel.tile.size));
      keep(r.rot, String(Math.round(((rel.tile.rotation * 180) / Math.PI) * 10) / 10));
      r.norm.checked = rel.tile.normalize;
    }
    keep(r.height, String(Math.round(rel.height * 100)));
    keep(r.edge, String(rel.edge));
    r.heightVal.textContent = rel.height > 0 ? `raised ${Math.round(rel.height * 100)} %` : rel.height < 0 ? `sunk ${Math.round(-rel.height * 100)} %` : 'flat';
    r.edgeVal.textContent = `${rel.edge} px`;
    // "fill pattern" without a pattern: the outline
    r.source.title = rel.source === 'pattern' && !first?.material.pattern ? 'This layer has no fill pattern: the outline is used' : "Where the relief's shape comes from";
  }

  /** The pattern the fields describe (undefined: none). */
  private patternFromFields(): SkinPattern | undefined {
    const tile = this.pat.select.value;
    if (!tile || tile === 'paste' || tile === 'file') return undefined;
    this.lastTile = tile;
    return {
      tile,
      size: Math.max(0.5, Number(this.pat.size.value) || 10),
      rotation: ((Number(this.pat.rot.value) || 0) * Math.PI) / 180,
      normalize: this.pat.norm.checked,
      to: { color: this.pat.color.value, metallic: Number(this.pat.metal.value) / 100, roughness: Number(this.pat.rough.value) / 100 },
    };
  }

  // ---------------------------------------------------------------- presets

  /** The saved presets from the host (the built-ins stay first). */
  setPresets(saved: SkinPreset[]): void {
    const chosen = this.preset.select.value;
    this.presets = [...BUILTIN_PRESETS, ...saved];
    const opts = [new Option('choose…', '')];
    for (const p of this.presets) opts.push(new Option(p.builtin ? `${p.name} (built-in)` : p.name, p.name));
    this.preset.select.replaceChildren(...opts);
    this.preset.select.value = this.presets.some((p) => p.name === chosen) ? chosen : '';
    this.preset.del.disabled = !this.presets.some((p) => p.name === this.preset.select.value && !p.builtin);
  }

  /** The fill (with its pattern) as the fields show it. */
  private fillMaterial(): SkinMaterial {
    const mat: SkinMaterial = { color: this.fill.color.value, metallic: Number(this.fill.metal.value) / 100, roughness: Number(this.fill.rough.value) / 100 };
    const pattern = this.patternFromFields();
    if (pattern) mat.pattern = pattern;
    // the selection's relief goes along (a preset "thick sticker")
    const doc = this.host.doc();
    const relief = doc && this.filled(doc)[0]?.material.relief;
    if (relief) mat.relief = structuredClone(relief);
    return mat;
  }

  private savePreset(): void {
    const name = this.preset.name.value.trim();
    if (!name) return this.preset.name.focus();
    this.onSavePreset(name, this.fillMaterial());
  }

  /** Put a material into the fill fields and onto the selection (one undo step) and new shapes. */
  useMaterial(m: SkinMaterial): void {
    this.fill.color.value = m.color;
    this.fill.metal.value = String(pct(m.metallic));
    this.fill.rough.value = String(pct(m.roughness));
    const p = m.pattern;
    if (p) {
      if (!p.tile.startsWith('builtin:')) this.listPatternTile(p.tile);
      this.pat.select.value = p.tile;
      this.pat.size.value = String(p.size);
      this.pat.rot.value = String(Math.round(((p.rotation * 180) / Math.PI) * 10) / 10);
      this.pat.norm.checked = p.normalize;
      this.pat.color.value = p.to.color;
      this.pat.metal.value = String(pct(p.to.metallic));
      this.pat.rough.value = String(pct(p.to.roughness));
    } else this.pat.select.value = '';
    this.applyFill(true, true, m.relief ?? null);
    this.render();
  }

  /** A picture arrived for the pattern tile: use it for the selection's fill (and new shapes), one undo step. */
  usePatternTile(file: string): void {
    if (this.pictureForRelief) {
      this.pictureForRelief = false;
      const r = this.rel;
      if (![...r.tile.options].some((o) => o.value === file)) {
        const o = document.createElement('option');
        o.value = o.textContent = file;
        r.tile.insertBefore(o, r.tile.querySelector('option[value="paste"]'));
      }
      r.tile.value = file;
      r.source.value = 'tile';
      this.applyRelief(true, true);
      return;
    }
    this.listPatternTile(file);
    this.pat.select.value = file;
    this.applyFill(true, true);
  }

  /** Make sure the pattern list has an entry for a picture tile. */
  private listPatternTile(file: string): void {
    if ([...this.pat.select.options].some((o) => o.value === file)) return;
    const o = document.createElement('option');
    o.value = file;
    o.textContent = `picture: ${file}`;
    this.pat.select.insertBefore(o, this.pat.select.querySelector('option[value="paste"]'));
  }

  /** `reliefNext` (with once): a preset's relief for the layers (null: none); undefined keeps each layer's own. */
  private applyFill(done: boolean, once = false, reliefNext?: SkinRelief | null): void {
    const mat: SkinMaterial = { color: this.fill.color.value, metallic: Number(this.fill.metal.value) / 100, roughness: Number(this.fill.rough.value) / 100 };
    const pattern = this.patternFromFields();
    if (pattern) mat.pattern = pattern;
    const widthPx = Math.max(1, Number(this.fill.width.value) || 1);
    // the last fill used is also the fill for the next new shape
    this.defaults = mat;
    this.lineWidthPx = widthPx;
    const doc = this.host.doc();
    this.pat.box.classList.toggle('on', !!pattern);
    if (!doc || !this.filled(doc).length) return;
    if (once) {
      // a single change (pattern picked): one undo step
      this.host.edit((d) =>
        this.filled(d).forEach((l) => {
          const relief = reliefNext === undefined ? l.material.relief : (reliefNext ?? undefined);
          l.material = structuredClone(mat);
          if (relief) l.material.relief = structuredClone(relief);
        }),
      );
      return;
    }
    // live while dragging; the final value is applied too (a checkbox or a typed number sends only "change")
    this.host.live((d) => {
      for (const l of this.filled(d)) {
        const relief = l.material.relief;
        l.material = structuredClone(mat);
        if (relief) l.material.relief = relief;
        if (l.type === 'shape' && l.kind === 'line') l.width = widthPx / d.height;
      }
    });
    if (done) this.host.endLive(true);
  }

  /**
   * One placement value typed in (pixels of the export size, degrees). One layer: its own centre/size/rotation.
   * Several: X/Y move them all (the centre of their bounds).
   */
  private applyPlacement(key: 'x' | 'y' | 'w' | 'h' | 'rot'): void {
    const doc = this.host.doc();
    const value = Number(this.place[key].value);
    if (!doc || !Number.isFinite(value) || !this.sel(doc).length) return;
    this.host.edit((d) => {
      const ls = this.sel(d);
      if (ls.length === 1) return setPlacement(ls[0]!, key, value, d.width, d.height);
      const b = layersBox(ls, d.width, d.height);
      if (!b || (key !== 'x' && key !== 'y')) return;
      const [cx, cy] = boxCentre(b);
      for (const l of ls) translateLayer(l, key === 'x' ? value - cx : 0, key === 'y' ? value - cy : 0, d.width, d.height);
    });
  }

  /** Opacity of every selected layer: live while dragging, one undo step per drag. */
  private applyOpacity(done: boolean): void {
    const v = Number(this.place.opacity.value) / 100;
    this.place.opacityVal.textContent = `${Math.round(v * 100)}%`;
    const doc = this.host.doc();
    if (!doc || !this.sel(doc).length) return;
    if (done) return this.host.endLive(true);
    this.host.live((d) => {
      for (const l of this.sel(d)) l.opacity = v;
    });
  }

  /** The placement fields from the selection (fields being typed in are left alone). */
  private renderPlacement(doc: SkinDoc): void {
    const ls = this.sel(doc);
    const p = this.place;
    p.box.classList.toggle('on', ls.length > 0);
    if (!ls.length) return;
    const one = ls.length === 1 ? ls[0]! : undefined;
    let at = one && placement(one, doc.width, doc.height);
    if (!one) {
      const b = layersBox(ls, doc.width, doc.height);
      if (b) at = { x: boxCentre(b)[0], y: boxCentre(b)[1], w: b[2] - b[0], h: b[3] - b[1], rot: 0 };
    }
    const isBox = (one?.type === 'shape' && !!one.box) || one?.type === 'image' || one?.type === 'text';
    p.label.textContent = one ? 'Placement' : `Placement (${ls.length} layers)`;
    const r = (v: number) => String(Math.round(v * 10) / 10);
    const set = (el: HTMLInputElement, v: number | undefined, enabled: boolean) => {
      el.disabled = !enabled || v === undefined;
      if (document.activeElement !== el) el.value = v === undefined ? '' : r(v);
    };
    set(p.x, at?.x, true);
    set(p.y, at?.y, true);
    // several layers: position only; a group or polygon scales its bounds; rotation in numbers for boxes only
    set(p.w, at?.w, !!one);
    set(p.h, at?.h, !!one);
    set(p.rot, isBox ? at?.rot : undefined, isBox);
    const op = Math.round(ls[0]!.opacity * 100);
    if (document.activeElement !== p.opacity) p.opacity.value = String(op);
    p.opacityVal.textContent = `${op}%`;
  }

  // ---------------------------------------------------------------- repeat

  /** Repeat on: 5 copies, each one and a half widths of the layer further right. */
  private toggleRepeat(on: boolean): void {
    this.host.edit((d) => {
      for (const l of this.sel(d)) {
        if (!on) {
          delete l.repeat;
          continue;
        }
        if (l.repeat) continue;
        const b = layerBox(l, d.width, d.height);
        if (!b) continue;
        l.repeat = { count: 5, step: [((b[2] - b[0]) * 1.5) / d.width, 0] };
      }
    });
  }

  /** Typed count / step for the selected repeated layers. */
  private applyRepeat(): void {
    const doc = this.host.doc();
    if (!doc || !this.sel(doc).some((l) => l.repeat)) return;
    const count = Math.round(Number(this.rep.count.value));
    const x = Number(this.rep.x.value);
    const y = Number(this.rep.y.value);
    if (!(count >= 1 && count <= 1000) || !Number.isFinite(x) || !Number.isFinite(y)) return this.render();
    this.host.edit((d) =>
      this.sel(d).forEach((l) => {
        if (l.repeat) l.repeat = { count, step: [x / d.width, y / d.height] };
      }),
    );
  }

  private renderRepeat(doc: SkinDoc): void {
    const ls = this.sel(doc);
    this.rep.box.classList.toggle('on', ls.length > 0);
    const r = ls.find((l) => l.repeat)?.repeat;
    this.rep.on.checked = !!r;
    this.rep.box.classList.toggle('off', !r);
    for (const el of [this.rep.count, this.rep.x, this.rep.y]) el.disabled = !r;
    if (!r) return;
    const keep = (el: HTMLInputElement, v: number) => document.activeElement !== el && (el.value = String(Math.round(v * 100) / 100));
    keep(this.rep.count, r.count);
    keep(this.rep.x, r.step[0] * doc.width);
    keep(this.rep.y, r.step[1] * doc.height);
  }

  // ---------------------------------------------------------------- fade

  /** Fade on: each selected layer fades across its own bounds, left (opaque) to right, with the typed stops. */
  private toggleFade(on: boolean): void {
    const stops = parseStops(this.fade.stops.value) ?? [[0, 1], [1, 0]];
    this.host.edit((d) => {
      for (const l of this.sel(d)) {
        if (!on) {
          delete l.fade;
          continue;
        }
        if (l.fade) continue;
        const b = extentBox(l, d.width, d.height);
        if (!b) continue;
        const y = (b[1] + b[3]) / 2 / d.height;
        const span = b[2] - b[0];
        // 15 % in from the sides, so the handles sit apart from the resize handles
        l.fade = { from: [(b[0] + span * 0.15) / d.width, y], to: [(b[2] - span * 0.15) / d.width, y], stops: stops.map((s) => [...s] as [number, number]) };
      }
    });
  }

  /** Typed stops for the selected faded layers (marked red when they can not be read). */
  private applyStops(): void {
    const stops = parseStops(this.fade.stops.value);
    this.fade.stops.classList.toggle('bad', !stops);
    if (!stops) return;
    const doc = this.host.doc();
    if (!doc || !this.sel(doc).some((l) => l.fade)) return;
    if (this.sel(doc).every((l) => !l.fade || formatStops(l.fade.stops) === formatStops(stops))) return;
    this.host.edit((d) =>
      this.sel(d).forEach((l) => {
        if (l.fade) l.fade.stops = stops.map((s) => [...s] as [number, number]);
      }),
    );
  }

  private renderFade(doc: SkinDoc): void {
    const ls = this.sel(doc);
    this.fade.box.classList.toggle('on', ls.length > 0);
    const f = ls.find((l) => l.fade)?.fade;
    this.fade.on.checked = !!f;
    this.fade.box.classList.toggle('off', !f);
    if (f && document.activeElement !== this.fade.stops) {
      this.fade.stops.value = formatStops(f.stops);
      this.fade.stops.classList.remove('bad');
    }
  }

  // ---------------------------------------------------------------- image layers

  /** Selected image layers (editable). */
  private images(doc: SkinDoc): SkinImage[] {
    return this.sel(doc).filter((l): l is SkinImage => l.type === 'image');
  }

  /** The image section: shown when images are selected; tint state of the first. */
  private renderImage(doc: SkinDoc): void {
    const imgs = this.images(doc);
    this.image.box.classList.toggle('on', imgs.length > 0);
    if (!imgs.length) return;
    const first = imgs[0]!;
    this.image.tint.checked = first.tint;
    this.image.info.textContent = `${first.file} · ${first.size[0]}×${first.size[1]} px${this.pictureMissing(first.file) ? ' · picture missing' : ''}`;
  }

  // ---------------------------------------------------------------- text layers

  private readonly fontPicker = new FontPicker();

  /** Selected text layers (editable). */
  private texts(doc: SkinDoc): SkinText[] {
    return this.sel(doc).filter((l): l is SkinText => l.type === 'text');
  }

  /** Change every selected text (one undo step); new texts take the result's type settings. */
  private editTexts(fn: (t: SkinText, doc: SkinDoc) => void): void {
    this.host.edit((d) => this.texts(d).forEach((t) => fn(t, d)));
    this.rememberTextStyle();
  }

  private rememberTextStyle(): void {
    const doc = this.host.doc();
    const t = doc && this.texts(doc)[0];
    if (t) this.tools.textStyle = { font: { ...t.font }, size: t.size, tracking: t.tracking, leading: t.leading, scaleX: t.scaleX, align: t.align, ...(t.outline ? { outline: { ...t.outline } } : {}) };
  }

  /** A family on a text: its own style if the family has it, else the nearest one. */
  private setFamily(t: SkinText, family: string): void {
    const faces = this.host.fonts()?.faces ?? [];
    const f = matchFace(faces, family, t.font.style);
    t.font = { family, style: f?.style ?? t.font.style };
  }

  private wireText(): void {
    const el = <T extends HTMLElement>(sel: string) => $<T>(this.root, sel);
    const fontBtn = el<HTMLButtonElement>('#textFont');
    fontBtn.addEventListener('click', () => {
      const doc = this.host.doc();
      const fonts = this.host.fonts();
      const first = doc && this.texts(doc)[0];
      if (!doc || !fonts || !first) return;
      let trying = false;
      const back = () => {
        if (trying) this.host.endLive(false);
        trying = false;
      };
      this.fontPicker.open(fontBtn, fonts, first.font.family, {
        // trying a family: a live change (Esc puts the old font back, no undo step)
        onTry: (family) => {
          if (!family) return back();
          trying = true;
          this.host.live((d) => this.texts(d).forEach((t) => this.setFamily(t, family)));
        },
        onPick: (family) => {
          this.host.live((d) => this.texts(d).forEach((t) => this.setFamily(t, family)));
          this.host.endLive(true);
          this.rememberTextStyle();
        },
        onCancel: back,
      });
    });
    el<HTMLSelectElement>('#textStyle').addEventListener('change', (e) => {
      const style = (e.target as HTMLSelectElement).value;
      this.editTexts((t) => (t.font = { family: t.font.family, style }));
    });
    const num = (sel: string, fn: (t: SkinText, v: number, doc: SkinDoc) => void, min = -Infinity) =>
      el<HTMLInputElement>(sel).addEventListener('change', (e) => {
        const v = Number((e.target as HTMLInputElement).value);
        if (!Number.isFinite(v) || v < min) return this.render();
        this.editTexts((t, d) => fn(t, v, d));
      });
    num('#textSize', (t, v, d) => (t.size = v / d.height), 1);
    num('#textTrack', (t, v) => (t.tracking = v));
    num('#textLead', (t, v) => (t.leading = v / 100), 10);
    num('#textWidth', (t, v) => (t.scaleX = v / 100), 5);
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('#textAlign [data-align]')) {
      b.addEventListener('click', () => this.editTexts((t) => (t.align = b.dataset.align as SkinText['align'])));
    }
    const outline = () => {
      const on = el<HTMLInputElement>('#textOutlineOn').checked;
      const color = el<HTMLInputElement>('#textOutlineColor').value;
      const px = Math.max(1, Number(el<HTMLInputElement>('#textOutlineW').value) || 1);
      this.editTexts((t, d) => {
        if (on) t.outline = { color, width: px / d.height };
        else delete t.outline;
      });
    };
    for (const sel of ['#textOutlineOn', '#textOutlineColor', '#textOutlineW']) el(sel).addEventListener('change', outline);
    el('#textType').addEventListener('click', () => {
      const doc = this.host.doc();
      const t = doc && this.texts(doc)[0];
      if (t) this.tools.editText(t.id);
    });
  }

  /** The Text section: shown when texts are selected; the first one's settings. */
  private renderText(doc: SkinDoc): void {
    const box = $(this.root, '#secText');
    const ts = this.bgSelected ? [] : this.texts(doc);
    box.classList.toggle('on', ts.length > 0);
    if (!ts.length) return;
    const t = ts[0]!;
    const fonts = this.host.fonts();
    const btn = $<HTMLButtonElement>(this.root, '#textFont');
    btn.replaceChildren();
    const name = document.createElement('span');
    name.textContent = t.font.family;
    name.style.fontFamily = `"${t.font.family.replace(/"/g, '')}", var(--vscode-font-family, sans-serif)`;
    const arrow = document.createElement('span');
    arrow.textContent = '▾';
    arrow.style.fontSize = '11px';
    btn.append(name, arrow);
    const problem = fonts?.problem(t.font);
    $(this.root, '#textFontNote').textContent = !fonts?.listed
      ? 'Looking for the fonts of this computer…'
      : problem?.kind === 'missing'
        ? `${t.font.family} ${t.font.style} is not on this computer: drawn in Arial, in the same place. Install it, or pick another font.`
        : problem?.kind === 'style'
          ? `${t.font.family} has no style "${t.font.style}" here: drawn in ${problem.used}.`
          : problem?.kind === 'failed'
            ? `${t.font.family} could not be loaded (${problem.message}): drawn in Arial.`
            : '';
    const styles = fonts?.faces.filter((f) => f.family.toLowerCase() === t.font.family.toLowerCase()).map((f) => f.style) ?? [];
    if (!styles.includes(t.font.style)) styles.unshift(t.font.style);
    const sel = $<HTMLSelectElement>(this.root, '#textStyle');
    if (sel.options.length !== styles.length || styles.some((s, i) => sel.options[i]!.value !== s)) {
      sel.replaceChildren(
        ...styles.map((s) => {
          const o = document.createElement('option');
          o.value = o.textContent = s;
          return o;
        }),
      );
    }
    sel.value = t.font.style;
    const put = (id: string, v: number) => {
      const i = $<HTMLInputElement>(this.root, id);
      if (document.activeElement !== i) i.value = String(Math.round(v * 10) / 10);
    };
    put('#textSize', t.size * doc.height);
    put('#textTrack', t.tracking);
    put('#textLead', t.leading * 100);
    put('#textWidth', t.scaleX * 100);
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('#textAlign [data-align]')) b.classList.toggle('on', b.dataset.align === t.align);
    $<HTMLInputElement>(this.root, '#textOutlineOn').checked = !!t.outline;
    $<HTMLInputElement>(this.root, '#textOutlineColor').value = t.outline?.color ?? '#ffffff';
    put('#textOutlineW', (t.outline?.width ?? 3 / doc.height) * doc.height);
  }

  // ---------------------------------------------------------------- drag to reorder / nest

  /** The ids a drag of this row moves: the selection if the row is in it, else the row alone. */
  private dragIds(doc: SkinDoc, id: string): string[] {
    return this.tools.selection.includes(id) ? outermost(doc, this.tools.selection) : [id];
  }

  /**
   * Where a drop at this pointer position goes: upper/lower half of a row = above/below it; on a group row the
   * middle half = into it. Under the last row = the bottom of the document's top-level list.
   */
  private dropAt(e: PointerEvent): { target?: string; place: DropPlace } | undefined {
    const box = this.list.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) return undefined;
    const rows = [...this.list.querySelectorAll<HTMLElement>('.lrow')];
    if (!rows.length) return undefined;
    for (const r of rows) {
      const b = r.getBoundingClientRect();
      if (e.clientY < b.top || e.clientY >= b.bottom) continue;
      const f = (e.clientY - b.top) / b.height;
      if (r.dataset.group === '1' && f > 0.25 && f < 0.75) return { target: r.dataset.id, place: 'into' };
      return { target: r.dataset.id, place: f < 0.5 ? 'above' : 'below' };
    }
    if (e.clientY >= rows[rows.length - 1]!.getBoundingClientRect().bottom) {
      const bottom = this.host.doc()?.layers[0];
      return bottom ? { target: bottom.id, place: 'below' } : undefined;
    }
    return undefined;
  }

  /** Whether the drop would change anything (tried on a copy, so a refused drop leaves no undo step). */
  private dropValid(doc: SkinDoc, ids: string[], drop: { target?: string; place: DropPlace }): boolean {
    const copy = JSON.parse(JSON.stringify(doc)) as SkinDoc;
    return moveLayers(copy, ids, drop.target, drop.place) && JSON.stringify(copy.layers) !== JSON.stringify(doc.layers);
  }

  private dragMove(e: PointerEvent): void {
    const p = this.press;
    if (!p) return;
    if (!p.dragging) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5) return;
      p.dragging = true;
      this.list.classList.add('dragging');
    }
    const doc = this.host.doc();
    const drop = this.dropAt(e);
    p.drop = doc && drop && this.dropValid(doc, this.dragIds(doc, p.id), drop) ? drop : undefined;
    for (const r of this.list.querySelectorAll<HTMLElement>('.lrow')) {
      r.classList.remove('drop-above', 'drop-below', 'drop-into');
      if (p.drop && r.dataset.id === p.drop.target) r.classList.add(`drop-${p.drop.place}`);
    }
  }

  private dragEnd(): void {
    const p = this.press;
    this.press = undefined;
    if (!p?.dragging) return;
    this.swallowClick = true;
    setTimeout(() => (this.swallowClick = false), 0);
    this.list.classList.remove('dragging');
    const doc = this.host.doc();
    if (doc && p.drop) {
      const ids = this.dragIds(doc, p.id);
      const drop = p.drop;
      this.host.edit((d) => moveLayers(d, ids, drop.target, drop.place));
      this.tools.select(ids);
    } else this.render();
  }

  /** Raise (+1) or lower (-1) each selected layer within its own list. */
  private restack(dir: 1 | -1): void {
    const doc = this.host.doc();
    if (!doc || !this.tools.selection.length) return;
    this.host.edit((d) => {
      const top = outermost(d, this.tools.selection);
      const ids = dir > 0 ? [...top].reverse() : top;
      for (const id of ids) {
        const f = findLayer(d, id);
        if (!f) continue;
        const to = f.index + dir;
        if (to < 0 || to >= f.list.length) continue;
        [f.list[f.index], f.list[to]] = [f.list[to]!, f.list[f.index]!];
      }
    });
  }

  /** Rebuild the list (with the style card under the selected row) from the document and the selection. */
  render(): void {
    this.viewing = true;
    try {
      this.renderNow();
    } finally {
      this.viewing = false;
    }
  }

  /** The selected layers the panel works on: editable ones; while drawing itself, linked mirrors too. */
  private sel(doc: SkinDoc): SkinLayer[] {
    return this.tools.editable(doc, this.viewing);
  }

  /** The mirror the Mirror section is about: the one selected layer, or the linked mirror it is inside. */
  private mirrorShown(doc: SkinDoc): SkinLayer | undefined {
    if (this.tools.selection.length !== 1) return undefined;
    const l = findLayer(doc, this.tools.selection[0]!)?.layer;
    if (!l) return undefined;
    return l.mirror ? l : linkedMirror(doc, l.id);
  }

  /** The group the Draw on part section is about: the one selected group, or the clipped group a selected layer is in. */
  private clipShown(doc: SkinDoc): (SkinLayer & { type: 'group' }) | undefined {
    if (this.tools.selection.length !== 1) return undefined;
    const l = findLayer(doc, this.tools.selection[0]!)?.layer;
    if (!l) return undefined;
    if (l.type === 'group') return l;
    return clipGroupOf(doc, l.id);
  }

  /** Change the shown group's clip parts (none left: the group is no longer clipped). One undo step. */
  private setClipParts(fn: (parts: string[]) => string[]): void {
    const doc = this.host.doc();
    const g = doc && this.clipShown(doc);
    if (!g) return;
    const was = g.clip?.parts ?? [];
    const parts = fn(was);
    if (parts.length === was.length && parts.every((p, i) => p === was[i])) return;
    this.host.edit((d) => {
      const l = findLayer(d, g.id)?.layer;
      if (l?.type !== 'group') return;
      const clip = withClipParts(l.clip, parts);
      if (clip) l.clip = clip;
      else delete l.clip;
      // a name the editor gave follows the parts
      if (was.length && parts.length && l.name === `On ${clipLabel(was)}`) l.name = `On ${clipLabel(parts)}`;
    });
    this.onShowPart(undefined);
    this.host.note(parts.length ? `${g.name} now shows only on ${parts.join(', ')}` : `${g.name} is no longer clipped`);
  }

  /** Drop a part's subpart: the group shows on the whole part again. One undo step. */
  private wholePart(group: string, part: string): void {
    this.host.edit((d) => {
      const l = findLayer(d, group)?.layer;
      if (l?.type !== 'group' || !l.clip) return;
      for (const k of ['faces', 'steps'] as const) {
        const m = l.clip[k];
        if (!m) continue;
        delete m[part];
        if (!Object.keys(m).length) delete l.clip[k];
      }
    });
    this.host.note(`${part}: the whole part again`);
  }

  /** The Draw on part section: the group's parts (each with ×; hover outlines it), Add a part, or where a layer inside one shows. */
  private renderClip(doc: SkinDoc): void {
    const box = $(this.root, '#secClip');
    const list = $(this.root, '#clipParts');
    const add = $<HTMLSelectElement>(this.root, '#clipAdd');
    const note = $(this.root, '#clipNote');
    const g = this.bgSelected ? undefined : this.clipShown(doc);
    box.classList.toggle('on', !!g);
    if (!g) return;
    const onCar = this.skinParts();
    const cur = g.clip?.parts ?? [];
    const missing = cur.filter((p) => !onCar.includes(p));
    const inside = this.tools.selection[0] !== g.id;
    const off = inside || !!effectiveFlags(doc, g.id).locked;
    const faces = g.clip?.faces ?? {};
    const active = this.subpartActive();
    const brushing = active?.group === g.id ? active.part : undefined;
    const steps = g.clip?.steps ?? {};
    const key = JSON.stringify([cur, missing, off, cur.map((p) => [faces[p]?.length ?? -1, steps[p]?.length ?? -1]), brushing, active?.mode]);
    if (list.dataset.key !== key) {
      list.dataset.key = key;
      list.replaceChildren(
        ...cur.map((p) => {
          const row = document.createElement('div');
          row.className = `clipRow${missing.includes(p) ? ' missing' : ''}${brushing === p ? ' brushing' : ''}`;
          const name = document.createElement('span');
          const sub = hasSubpart(g.clip, p);
          name.textContent = missing.includes(p) ? `${p} (not on this car)` : sub ? `${p} (subpart)` : p;
          name.title = sub ? `${p}: only what was chosen with Subpart (${(faces[p]?.length ?? 0) / 2} triangle spots, ${steps[p]?.length ?? 0} lasso/brush steps)` : p;
          const button = (text: string, title: string, fn: () => void, cls = '') => {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = text;
            b.title = title;
            b.className = cls;
            b.disabled = off;
            b.addEventListener('click', fn);
            return b;
          };
          const subBtn = button(
            brushing === p ? 'Done' : 'Subpart',
            brushing === p
              ? 'Stop choosing triangles (Esc)'
              : `Show only part of ${p}: brush its triangles (flat skin or car) or draw lasso areas anywhere on it (flat skin); Shift takes away`,
            () => this.onSubpart(g.id, p),
            `sub${brushing === p ? ' on' : ''}`,
          );
          subBtn.disabled = off || missing.includes(p);
          const x = button('×', cur.length > 1 ? `Take ${p} off` : `Take ${p} off: the group shows on the whole skin again`, () => this.setClipParts((parts) => parts.filter((q) => q !== p)), 'x');
          row.addEventListener('mouseenter', () => this.onShowPart(missing.includes(p) ? undefined : p));
          row.append(name, subBtn);
          if (sub) row.append(button('Whole', `Show the whole of ${p} again (drop its subpart)`, () => this.wholePart(g.id, p), 'whole'));
          row.append(x);
          if (brushing !== p) return [row];
          // the subpart tools, under the part being chosen
          const modes = document.createElement('div');
          modes.className = 'clipModes';
          for (const [m, label, tip] of [
            ['brush', 'Brush (B)', 'Brush triangles: left adds, Shift+left takes off, double-click a whole piece, Shift+wheel size; flat skin or car'],
            ['lasso', 'Lasso (L)', 'Lasso an area anywhere on the part (flat skin only): drag freehand, or click points and close on the first point / double-click / Enter; Shift at the start cuts'],
          ] as const) {
            const b = button(label, tip, () => this.onSubpartMode(m), `mode-${m}${active?.mode === m ? ' on' : ''}`);
            modes.append(b);
          }
          return [row, modes];
        }).flat(),
      );
    }
    const opts: Array<[string, string]> = [['', 'a part…'], ...onCar.filter((p) => !cur.includes(p)).map((p) => [p, p] as [string, string])];
    if (add.options.length !== opts.length || opts.some(([v], i) => add.options[i]!.value !== v)) {
      add.replaceChildren(
        ...opts.map(([v, t]) => {
          const o = document.createElement('option');
          o.value = v;
          o.textContent = t;
          return o;
        }),
      );
    }
    add.value = '';
    add.disabled = off;
    const shown = cur.filter((p) => onCar.includes(p));
    const on = shown.join(', ');
    note.classList.toggle('bad', missing.length > 0);
    note.textContent = !cur.length
      ? 'Add a part: everything in this group then shows only on it.'
      : !shown.length
        ? 'This car has none of these parts (or they are hidden): the group is drawn on the whole skin.'
        : `${missing.length ? `Not on this car (or hidden): ${missing.join(', ')}. ` : ''}${
            inside
              ? `In ${g.name}: shows only on ${on}. New shapes go into ${g.name} while a layer in it is selected.`
              : `Everything in ${g.name} shows only on ${on}. New shapes go into it while it (or a layer in it) is selected; the rest of the skin is dimmed. Draw on part + Shift+click adds parts too.`
          }`;
  }

  /** The Mirror section: a mirror's link, picture switch and original; an original's mirror. */
  private renderMirror(doc: SkinDoc): void {
    const x = this.mir;
    const one = this.tools.selection.length === 1 ? findLayer(doc, this.tools.selection[0]!)?.layer : undefined;
    const m = this.mirrorShown(doc);
    const made = !m && one ? mirrorOf(doc, one.id) : undefined;
    x.box.classList.toggle('on', !this.bgSelected && !!(m || made));
    this.mirGoTo = undefined;
    x.go.style.display = '';
    if (made) {
      x.linkRow.style.display = 'none';
      x.readsRow.style.display = 'none';
      x.note.classList.remove('bad');
      x.note.textContent = `Mirrored to the other side of the car as ${made.name}${made.mirror?.linked ? ' (linked: it follows this layer)' : ' (unlinked)'}.`;
      x.go.textContent = 'Select the mirror';
      this.mirGoTo = made.id;
      return;
    }
    if (!m?.mirror) return;
    const orig = findLayer(doc, m.mirror.of)?.layer;
    x.linkRow.style.display = '';
    x.linked.checked = m.mirror.linked;
    x.of.textContent = orig?.name ?? '(deleted)';
    const trouble = m.mirror.linked ? this.mirrorTrouble(m.id) : undefined;
    x.note.classList.toggle('bad', !!trouble);
    x.note.textContent = trouble
      ? `⚠ Can't follow: ${trouble}. It stays where it was.`
      : m.mirror.linked
        ? `Follows ${orig?.name ?? 'its original'}: change the original, or unlink to change this one on its own.`
        : 'On its own. Linking again puts it back where the original says.';
    const pictures = [...walkLayers([m])].some((w) => w.layer.type === 'image');
    x.readsRow.style.display = pictures ? '' : 'none';
    x.reads.value = m.mirror.mirrored ? 'mirrored' : 'forwards';
    x.reads.disabled = !m.mirror.linked;
    x.go.textContent = 'Select the original';
    x.go.style.display = orig ? '' : 'none';
    this.mirGoTo = orig?.id;
  }

  /** Rebuild the list and the style pane from the document and the selection. */
  private renderNow(): void {
    const doc = this.host.doc();
    const key = this.tools.selection.join(',');
    if (key !== this.selKey && !this.bgArm) this.bgSelected = false;
    this.selKey = key;
    this.bgArm = false;
    if (this.tools.selection.length) this.bgSelected = false;
    this.place.box.classList.toggle('on', false);
    if (!doc) {
      this.setRows([]);
      return;
    }
    const rows: HTMLElement[] = [];
    const addRows = (layers: SkinLayer[], depth: number) => {
      for (let i = layers.length - 1; i >= 0; i--) {
        const l = layers[i]!;
        rows.push(this.row(doc, l, depth));
        rows.push(...this.fxLines(l, depth));
        if (l.type === 'group' && l.open) addRows(l.children, depth + 1);
      }
    };
    addRows(doc.layers, 0);
    if (!doc.layers.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = 'No layers yet: pick a shape tool on the rail and draw on the skin.';
      rows.push(empty);
    }
    rows.push(this.bgRow());
    this.setRows(rows);
    this.renderPlacement(doc);
    const editable = this.sel(doc);
    $<HTMLButtonElement>(this.root, '#layerGroup').disabled = !this.tools.canGroup(doc);
    $<HTMLButtonElement>(this.root, '#layerUngroup').disabled = !editable.some((l) => l.type === 'group');
    this.renderCard(doc);
    // the fill shows the first selected shape or image, else the fill new shapes get
    const first = this.filled(doc)[0];
    const m = first ? first.material : this.defaults;
    this.fill.label.textContent = editable.some((l) => l.type === 'group') ? 'Fill (every layer inside)' : 'Fill';
    this.fill.color.value = m.color;
    this.fill.metal.value = String(pct(m.metallic));
    this.fill.rough.value = String(pct(m.roughness));
    const line = first?.type === 'shape' && first.kind === 'line' ? first : undefined;
    this.fill.width.value = String(line ? Math.round((line.width ?? 0) * doc.height) : this.lineWidthPx);
    this.card.widthRow.style.display = this.filled(doc).some((l) => l.type === 'shape' && l.kind === 'line') ? '' : 'none';
    const p = m.pattern;
    if (p && !p.tile.startsWith('builtin:')) this.listPatternTile(p.tile);
    this.pat.select.value = p?.tile ?? '';
    this.pat.box.classList.toggle('on', !!p);
    this.card.patOn.checked = !!p;
    this.card.patSec.classList.toggle('off', !p);
    if (p) {
      const keep = (el: HTMLInputElement, v: string) => document.activeElement !== el && (el.value = v);
      keep(this.pat.size, String(p.size));
      keep(this.pat.rot, String(Math.round((p.rotation * 180) / Math.PI * 10) / 10));
      this.pat.norm.checked = p.normalize;
      this.pat.color.value = p.to.color;
      keep(this.pat.metal, String(pct(p.to.metallic)));
      keep(this.pat.rough, String(pct(p.to.roughness)));
    }
    this.renderRelief(first);
    this.renderImage(doc);
    this.renderText(doc);
    this.renderFade(doc);
    this.renderRepeat(doc);
    this.renderFolds();
    if (this.focusSec) {
      this.root.querySelector(`#styleCard .ssec[data-sec="${this.focusSec}"]`)?.scrollIntoView({ block: 'nearest' });
      this.focusSec = undefined;
    }
  }

  /** Put the rows in the list; the style pane under it shows the selection (or says nothing is selected). */
  private setRows(rows: HTMLElement[]): void {
    this.list.replaceChildren(...rows);
    const card = this.card.box;
    card.classList.toggle('none', !this.bgSelected && !this.tools.selection.length);
    card.classList.toggle('closed', this.cardClosed);
    const btn = $(this.root, '#styleClose');
    btn.textContent = this.cardClosed ? '▴' : '▾';
    btn.title = this.cardClosed ? 'Open the style pane' : 'Fold the style pane (it stays folded)';
  }

  /** Fold or open the style pane (the selection stays); remembered. */
  private setCardClosed(closed: boolean): void {
    this.cardClosed = closed;
    this.savePane();
    this.render();
  }

  /** Style pane height (px; undefined: the default) and fold, remembered by the webview's local storage. */
  private paneHeight: number | undefined;
  private loadPane(): void {
    try {
      const s = JSON.parse(localStorage.getItem(PANE_KEY) ?? 'null') as { h?: number; closed?: boolean } | null;
      if (typeof s?.h === 'number') this.setPaneHeight(s.h);
      this.cardClosed = s?.closed === true;
    } catch {
      // no storage: defaults
    }
  }
  private savePane(): void {
    try {
      localStorage.setItem(PANE_KEY, JSON.stringify({ h: this.paneHeight, closed: this.cardClosed }));
    } catch {
      // no storage: not remembered
    }
  }
  private setPaneHeight(h: number | undefined): void {
    const room = this.root.clientHeight;
    const max = room > 0 ? Math.max(PANE_MIN, room - 120) : Infinity;
    this.paneHeight = h === undefined ? undefined : Math.round(Math.min(max, Math.max(PANE_MIN, h)));
    if (this.paneHeight === undefined) this.root.style.removeProperty('--pane-h');
    else this.root.style.setProperty('--pane-h', `${this.paneHeight}px`);
  }

  /** The line between the list and the style pane: drag to resize (a folded pane opens), double-click: default. */
  private paneDivider(split: HTMLElement): void {
    let start: { y: number; h: number } | undefined;
    split.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (this.cardClosed) this.setCardClosed(false);
      start = { y: e.clientY, h: this.card.box.offsetHeight };
      split.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    split.addEventListener('pointermove', (e) => start && this.setPaneHeight(start.h - (e.clientY - start.y)));
    const end = () => {
      if (!start) return;
      start = undefined;
      this.savePane();
    };
    split.addEventListener('pointerup', end);
    split.addEventListener('pointercancel', end);
    split.addEventListener('dblclick', () => {
      this.setPaneHeight(undefined);
      this.savePane();
    });
  }

  /** Title, swatch and note of the card: Background, one layer, a group, or several layers. */
  private renderCard(doc: SkinDoc): void {
    const c = this.card;
    c.box.classList.toggle('bg', this.bgSelected);
    // only linked mirrors selected: their style is shown, but follows the original
    c.box.classList.toggle('follows', !this.bgSelected && this.tools.selection.length > 0 && !this.tools.editable(doc).length && this.tools.selection.some((id) => !!linkedMirror(doc, id)));
    this.renderMirror(doc);
    this.renderClip(doc);
    const b = (t: string) => Object.assign(document.createElement('b'), { textContent: t });
    if (this.bgSelected) {
      c.title.replaceChildren(b('Background'));
      c.note.textContent = 'Under every layer; also what the export shows where nothing is drawn.';
      this.paintBgSwatches();
      return;
    }
    const ls = this.tools.selection.map((id) => findLayer(doc, id)).filter((f) => !!f);
    if (!ls.length) {
      c.title.replaceChildren('Style');
      c.note.textContent = 'Nothing selected: click a layer, or Background, to see its style here.';
      this.swatch(c.swatch, undefined);
      return;
    }
    const one = ls.length === 1 ? ls[0]! : undefined;
    $<HTMLButtonElement>(this.root, '#styleCopy').disabled = false;
    const clip = this.tools.styleClip;
    const paste = $<HTMLButtonElement>(this.root, '#stylePaste');
    paste.disabled = !clip;
    paste.title = clip ? `Paste the style of ${clip.name} onto the selected layers (Ctrl+Alt+V)` : 'Paste a copied style onto the selected layers (Ctrl+Alt+V); copy one first';
    c.note.textContent = '';
    if (!one) {
      $<HTMLButtonElement>(this.root, '#styleCopy').disabled = true;
      c.title.replaceChildren('Style of ', b(`${ls.length} layers`));
      c.note.textContent = 'Changes apply to every selected layer.';
      this.swatch(c.swatch, ls[0]?.layer);
      return;
    }
    const l = one.layer;
    this.swatch(c.swatch, l);
    if (l.type === 'group') {
      c.title.replaceChildren('Style of group ', b(l.name));
      c.note.textContent = `Fill paints every layer inside (${l.children.length}); fade, repeat, opacity and placement act on the group as one.`;
    } else c.title.replaceChildren('Style of ', b(l.name), ...(one.parent ? [` in ${one.parent.name}`] : []));
  }

  /** Folded sections show only their header; the arrow says which way. */
  private renderFolds(): void {
    for (const sec of this.root.querySelectorAll<HTMLElement>('#styleCard .ssec[data-sec]')) {
      const f = this.folded.has(sec.dataset.sec!);
      sec.classList.toggle('folded', f);
      const tw = sec.querySelector('.tw');
      if (tw) tw.textContent = f ? '▸' : '▾';
    }
  }

  /** A row's swatch: the fill colour (striped with a pattern), a picture or a folder. */
  private swatch(el: HTMLElement, l: SkinLayer | undefined): void {
    el.className = 'lsw';
    el.textContent = '';
    el.style.background = '';
    el.style.color = '';
    el.style.font = '';
    if (!l) return;
    if (l.type === 'group') {
      el.classList.add('icon');
      el.textContent = '📁';
    } else if (l.type === 'image' && !l.tint) {
      el.classList.add('icon');
      el.textContent = '🖼';
    } else if (l.type === 'text') {
      // a T in the fill colour (on a neutral tile, readable for white text too)
      el.classList.add('icon');
      el.textContent = 'T';
      el.style.color = l.material.color;
      el.style.background = '#6b6b6b';
      el.style.font = '700 11px Georgia, serif';
    } else {
      el.style.backgroundColor = l.material.color;
      if (l.material.pattern) el.classList.add('pat');
    }
  }

  private paintBgSwatches(): void {
    const color = (document.getElementById('skinColor') as HTMLInputElement | null)?.value ?? '#ffffff';
    for (const el of this.root.querySelectorAll<HTMLElement>('.lrow-bg .lsw')) el.style.backgroundColor = color;
    if (this.bgSelected) {
      this.card.swatch.className = 'lsw';
      this.card.swatch.textContent = '';
      this.card.swatch.style.backgroundColor = color;
    }
  }

  /** The Background row at the bottom: selecting it opens the background material. */
  private bgRow(): HTMLElement {
    const r = document.createElement('div');
    r.className = `lrow-bg${this.bgSelected ? ' sel' : ''}`;
    r.dataset.id = 'background';
    r.title = 'The material under every layer';
    const pad = document.createElement('span');
    pad.style.width = '48px';
    pad.style.flex = 'none';
    const sw = document.createElement('span');
    sw.className = 'lsw';
    sw.style.backgroundColor = (document.getElementById('skinColor') as HTMLInputElement | null)?.value ?? '#ffffff';
    const name = document.createElement('span');
    name.className = 'lname';
    name.textContent = 'Background';
    r.append(pad, sw, name);
    r.addEventListener('click', () => {
      this.bgSelected = true;
      this.bgArm = true;
      this.tools.select([]);
      this.render();
    });
    r.addEventListener('contextmenu', (e) => e.preventDefault());
    return r;
  }

  /** The effect lines under a layer that is not open: click one to open the layer at that setting. */
  private fxLines(l: SkinLayer, depth: number): HTMLElement[] {
    const fx: Array<[string, string]> = [];
    if (l.type !== 'group' && l.material.pattern) fx.push(['pattern', 'Pattern']);
    if (l.type !== 'group' && l.material.relief) fx.push(['relief', l.material.relief.height < 0 ? 'Relief (sunk)' : 'Relief (raised)']);
    if (l.fade) fx.push(['fade', 'Fade']);
    if (l.repeat) fx.push(['repeat', `Repeat × ${l.repeat.count}`]);
    return fx.map(([sec, label]) => {
      const d = document.createElement('div');
      d.className = 'fxl';
      d.dataset.id = l.id;
      d.dataset.sec = sec;
      d.style.paddingLeft = `${4 + depth * 14 + 60}px`;
      d.textContent = `◦ ${label}`;
      d.title = `Open ${l.name} at ${label}`;
      d.addEventListener('click', () => {
        this.folded.delete(sec);
        this.cardClosed = false;
        this.savePane();
        this.focusSec = sec;
        this.tools.select([l.id]);
        this.render();
      });
      return d;
    });
  }

  // ---------------------------------------------------------------- right-click menu

  /** Run an action on these layers as if they were selected; put the old selection back after, if asked. */
  private withSelection(ids: string[], fn: () => void, restore: boolean): void {
    const prev = [...this.tools.selection];
    this.tools.select(ids);
    fn();
    const d = this.host.doc();
    if (restore && d) this.tools.select(prev.filter((id) => findLayer(d, id)));
  }

  private closeMenu(): void {
    this.menu.classList.remove('on');
  }

  /** The row menu: acts on the row (or on the selection when the row is part of it) without opening it. */
  private openMenu(doc: SkinDoc, l: SkinLayer, x: number, y: number): void {
    const ids = this.tools.selection.includes(l.id) ? outermost(doc, this.tools.selection) : [l.id];
    const flip = (k: 'visible' | 'locked') => () =>
      this.host.edit((d) =>
        ids.forEach((id) => {
          const f = findLayer(d, id);
          if (f) f.layer[k] = !l[k];
        }),
      );
    const items: Array<[string, string, () => void] | 0> = [
      ...(ids.length === 1 ? [['Rename', 'double-click', () => ((this.renaming = l.id), this.render())] as [string, string, () => void]] : []),
      ['Duplicate', 'Ctrl+D', () => this.withSelection(ids, () => this.tools.duplicateSelection(), false)],
      ['Delete', 'Del', () => this.withSelection(ids, () => this.tools.deleteSelection(), true)],
      0,
      ['Group', 'G', () => this.withSelection(ids, () => this.tools.groupSelection(), false)],
      ...(l.type === 'group' ? [['Ungroup', 'Shift+G', () => this.withSelection(ids, () => this.tools.ungroupSelection(), false)] as [string, string, () => void]] : []),
      0,
      ['Copy style', 'Ctrl+Alt+C', () => this.withSelection([l.id], () => this.tools.copyStyleOfSelection(), true)],
      ...(this.tools.styleClip ? [['Paste style', 'Ctrl+Alt+V', () => this.withSelection(ids, () => this.tools.pasteStyleOnSelection(), true)] as [string, string, () => void]] : []),
      ['Clear style', '', () => this.withSelection(ids, () => this.tools.clearStyleOfSelection(), true)],
      0,
      ['Flip horizontal', 'Shift+H', () => this.withSelection(ids, () => this.tools.flipSelection('h'), true)],
      ['Flip vertical', 'Shift+V', () => this.withSelection(ids, () => this.tools.flipSelection('v'), true)],
      ['Mirror to other side', 'Shift+M', () => this.withSelection(ids, () => this.onMirror(), false)],
      0,
      ['Raise', '', () => this.withSelection(ids, () => this.restack(1), true)],
      ['Lower', '', () => this.withSelection(ids, () => this.restack(-1), true)],
      0,
      [l.visible ? 'Hide' : 'Show', '', flip('visible')],
      [l.locked ? 'Unlock' : 'Lock', '', flip('locked')],
    ];
    this.menu.replaceChildren(
      ...items.map((it) => {
        if (!it) return document.createElement('hr');
        const d = document.createElement('div');
        d.dataset.item = it[0];
        const k = document.createElement('span');
        k.textContent = it[1];
        d.append(it[0], k);
        d.addEventListener('click', () => {
          this.closeMenu();
          it[2]();
        });
        return d;
      }),
    );
    this.menu.classList.add('on');
    const w = this.menu.offsetWidth;
    const h = this.menu.offsetHeight;
    this.menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - w - 4))}px`;
    this.menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - h - 4))}px`;
  }

  private row(doc: SkinDoc, l: SkinLayer, depth: number): HTMLElement {
    const r = document.createElement('div');
    r.className = 'lrow';
    r.dataset.id = l.id;
    if (l.type === 'group') r.dataset.group = '1';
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
    const twist = document.createElement('span');
    twist.className = 'ltwist';
    if (l.type === 'group') {
      twist.textContent = l.open ? '▾' : '▸';
      twist.title = l.open ? 'Fold' : 'Unfold';
      // folding is a view setting (saved with the project, but not an undo step)
      twist.addEventListener('click', (e) => {
        e.stopPropagation();
        const f = findLayer(doc, l.id);
        if (f?.layer.type === 'group') f.layer.open = !f.layer.open;
        this.render();
      });
    }
    r.append(twist);
    const sw = document.createElement('span');
    this.swatch(sw, l);
    r.append(sw);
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
      name.textContent = l.type === 'group' ? `${l.name} (${l.children.length})` : l.name;
      name.title = 'Double-click to rename';
      name.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.renaming = l.id;
        this.render();
      });
      r.append(name);
    }
    // mirrors: linked / own / can't follow; an original: mirrored
    const tag = document.createElement('span');
    tag.className = 'mtag';
    if (l.mirror) {
      const bad = l.mirror.linked && this.mirrorTrouble(l.id);
      tag.textContent = bad ? "⚠ can't follow" : l.mirror.linked ? '⇋ linked' : '⇋ own';
      tag.title = bad || (l.mirror.linked ? 'A mirror that follows its original' : 'A mirror, unlinked: changed on its own');
      tag.classList.toggle('bad', !!bad);
    } else if (mirrorOf(doc, l.id)) {
      tag.textContent = '⇋ mirrored';
      tag.title = 'This layer has a mirror on the other side of the car';
    }
    if (tag.textContent) r.append(tag);
    if (l.type === 'group' && l.clip) {
      const c = document.createElement('span');
      c.className = 'ctag';
      c.textContent = `✂ ${clipLabel(l.clip.parts)}`;
      c.title = `Shows only on ${l.clip.parts.join(', ')} (draw on part)`;
      r.append(c);
    }
    if (l.fade || l.repeat || (l.type !== 'group' && l.material.pattern)) {
      const fx = document.createElement('span');
      fx.className = 'lfx';
      fx.textContent = 'fx';
      fx.title = 'Has effects (listed under the layer)';
      r.append(fx);
    }
    if (l.opacity < 1) {
      const op = document.createElement('span');
      op.className = 'lop';
      op.textContent = `${Math.round(l.opacity * 100)}%`;
      op.title = 'Opacity';
      r.append(op);
    }
    r.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.ltog, .ltwist, input')) return;
      this.press = { id: l.id, x: e.clientX, y: e.clientY, dragging: false };
    });
    r.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openMenu(doc, l, e.clientX, e.clientY);
    });
    r.addEventListener('click', (e) => {
      if (this.swallowClick) return;
      const sel = this.tools.selection;
      this.tools.select(e.shiftKey ? (sel.includes(l.id) ? sel.filter((id) => id !== l.id) : [...sel, l.id]) : [l.id]);
    });
    return r;
  }
}
