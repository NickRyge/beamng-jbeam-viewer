// The skin editor's side of the agent (MCP) tools (docs/agent-mcp.md): answers 'agent/request' from the host on
// the live document. Edits go through the editor's own undo (one step per call), so the user sees each one and
// can take it back. main.ts hands in what this needs (AgentContext); the document operations themselves are
// pure (src/skin/agentOps.ts).
import { agentView, AgentOpError, applyAgentOps, layerOutline } from '../skin/agentOps';
import { ancestors, findLayer, walkLayers, type SkinDoc, type SkinLayer, type SkinLeaf } from '../skin/project';
import { drawnBox, type Px } from '../skin/transform';
import type { AgentRequest } from '../protocol/messages';
import { leafPath, repeatOffsets } from './skinTools';

export interface AgentContext {
  /** enter Skin mode if needed; false: no vehicle to paint (or no skin) */
  ensureSkin(): boolean;
  doc(): SkinDoc | undefined;
  vehicle(): string;
  project(): { path?: string; dirty: boolean };
  selection(): string[];
  select(ids: string[]): void;
  /** one undoable change: the editor's own edit (redraws, mirrors and texts follow) */
  edit(fn: (doc: SkinDoc) => void): void;
  undo(steps: number): number;
  /** mirror the selection to the other side of the car; returns what the editor said */
  mirrorSelection(): string;
  /** the skin parts shown (mesh -> skin-UV triangles, v down) and the ones the user hid */
  parts(): { tris: Map<string, Float32Array>; hidden: string[] } | undefined;
  /** the mesh a part mirrors onto, if known */
  partner(mesh: string): string | undefined;
  /** RGBA (rows top first): the flat skin (guides: mask and layout) or the car from a side */
  renderFlat(w: number, h: number, guides: boolean): Uint8Array;
  renderCar(view: string, w: number, h: number): Uint8Array;
  encodePng(px: Uint8Array, w: number, h: number): Promise<Uint8Array>;
  /** wait until texts can be drawn (fonts loaded) */
  fontsReady(): Promise<void>;
}

const round = (v: number) => Math.round(v * 1e5) / 1e5;

export class SkinAgent {
  /** which part each pixel of a small map of the sheet belongs to (made once per set of parts) */
  private idMap: { key: Map<string, Float32Array>; w: number; h: number; ids: Int32Array; names: string[] } | undefined;

  constructor(private readonly c: AgentContext) {}

  async handle(req: AgentRequest): Promise<unknown> {
    if (!this.c.ensureSkin()) throw new Error('The viewer has no skin to edit (no vehicle loaded, or the vehicle has no skin material). Ask the user to open a vehicle with a skin.');
    const doc = this.c.doc();
    if (!doc) throw new Error('The skin editor has no document open.');
    switch (req.op) {
      case 'state': {
        const p = this.c.project();
        return {
          vehicle: this.c.vehicle(),
          project: { name: doc.name, file: p.path ?? null, unsavedChanges: p.dirty, width: doc.width, height: doc.height },
          background: doc.background,
          // the user's guide lines: where they want things lined up (angle in radians, 0 = horizontal, π/2 = vertical)
          guides: (doc.guides ?? []).map((g) => ({ at: g.at.map(round), angle: round(g.angle) })),
          selection: this.c.selection(),
          outline: layerOutline(doc),
          ...(req.layers ? { layers: agentView(doc.layers) } : {}),
        };
      }
      case 'layers':
        return req.ids.map((id) => {
          const f = findLayer(doc, id);
          if (!f) throw new Error(`no layer "${id}"`);
          return (agentView([f.layer]) as unknown[])[0];
        });
      case 'parts':
        return this.partsList();
      case 'layerParts':
        return this.layerParts(doc, req.ids);
      case 'render':
        return this.render(doc, req.views, req.width);
      case 'apply': {
        let r;
        try {
          r = applyAgentOps(doc, req.ops);
        } catch (e) {
          if (e instanceof AgentOpError) throw new Error(`Nothing changed: ${e.message}`);
          throw e;
        }
        this.c.edit((d) => {
          d.layers = r.doc.layers;
          d.background = r.doc.background;
          d.guides = r.doc.guides;
        });
        if (r.made.length) this.c.select(r.made);
        return { ok: true, made: r.made, refs: r.refs, outline: layerOutline(this.c.doc()!) };
      }
      case 'mirror': {
        for (const id of req.ids) if (!findLayer(doc, id)) throw new Error(`no layer "${id}"`);
        this.c.select(req.ids);
        const note = this.c.mirrorSelection();
        if (/^Not mirrored|^Mirror:/.test(note)) throw new Error(note);
        return { note, mirrors: this.c.selection() };
      }
      case 'select':
        for (const id of req.ids) if (!findLayer(doc, id)) throw new Error(`no layer "${id}"`);
        this.c.select(req.ids);
        return { selection: this.c.selection() };
      case 'undo':
        return { undone: this.c.undo(req.steps) };
    }
  }

  /** Every skin part with its UV bounds, centre, share of the sheet and mirror partner. */
  private partsList(): unknown {
    const p = this.c.parts();
    if (!p) return [];
    const out = [...p.tris].map(([mesh, t]) => {
      let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity, area = 0, cu = 0, cv = 0;
      for (let i = 0; i + 5 < t.length; i += 6) {
        const a = Math.abs((t[i + 2]! - t[i]!) * (t[i + 5]! - t[i + 1]!) - (t[i + 4]! - t[i]!) * (t[i + 3]! - t[i + 1]!)) / 2;
        area += a;
        cu += (a * (t[i]! + t[i + 2]! + t[i + 4]!)) / 3;
        cv += (a * (t[i + 1]! + t[i + 3]! + t[i + 5]!)) / 3;
        for (let k = 0; k < 6; k += 2) {
          u0 = Math.min(u0, t[i + k]!);
          u1 = Math.max(u1, t[i + k]!);
          v0 = Math.min(v0, t[i + k + 1]!);
          v1 = Math.max(v1, t[i + k + 1]!);
        }
      }
      const partner = this.c.partner(mesh);
      return {
        mesh,
        uvBox: [round(u0), round(v0), round(u1), round(v1)],
        centre: area > 0 ? [round(cu / area), round(cv / area)] : [round((u0 + u1) / 2), round((v0 + v1) / 2)],
        share: round(area),
        ...(partner && partner !== mesh ? { partner } : {}),
      };
    });
    out.sort((a, b) => b.share - a.share);
    return { parts: out, hiddenByUser: p.hidden };
  }

  /** A map of the sheet (w × h) giving each pixel its part: the smallest triangle wins where parts overlap, like picking. */
  private partMap(): NonNullable<SkinAgent['idMap']> | undefined {
    const p = this.c.parts();
    if (!p) return undefined;
    if (this.idMap?.key === p.tris) return this.idMap;
    const w = 1024;
    const h = 1024;
    const ids = new Int32Array(w * h).fill(-1);
    const best = new Float32Array(w * h).fill(Infinity);
    const names = [...p.tris.keys()];
    names.forEach((mesh, n) => {
      const t = p.tris.get(mesh)!;
      for (let i = 0; i + 5 < t.length; i += 6) {
        const ax = t[i]! * w, ay = t[i + 1]! * h, bx = t[i + 2]! * w, by = t[i + 3]! * h, cx = t[i + 4]! * w, cy = t[i + 5]! * h;
        const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
        if (d === 0) continue;
        const area = Math.abs(d);
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
        const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const px = x + 0.5, py = y + 0.5;
            const s = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / d;
            const r = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / d;
            if (s < 0 || r < 0 || s + r > 1) continue;
            const k = y * w + x;
            if (area < best[k]!) {
              best[k] = area;
              ids[k] = n;
            }
          }
        }
      }
    });
    this.idMap = { key: p.tris, w, h, ids, names };
    return this.idMap;
  }

  /** Per layer: the parts it lies over and its share on each (from points spread over what it draws). */
  private layerParts(doc: SkinDoc, ids?: string[]): unknown {
    const map = this.partMap();
    if (!map) return [];
    const W = doc.width;
    const H = doc.height;
    const ctx = document.createElement('canvas').getContext('2d')!;
    const leaves = (l: SkinLayer): SkinLeaf[] => (l.type === 'group' ? l.children.flatMap(leaves) : [l]);
    const roots = ids ? ids.map((id) => findLayer(doc, id)?.layer ?? fail(`no layer "${id}"`)) : [...walkLayers(doc.layers)].map((w) => w.layer).filter((l) => l.type !== 'group');
    const out: unknown[] = [];
    for (const root of roots) {
      const counts = new Map<string, number>();
      let total = 0;
      for (const leaf of leaves(root)) {
        const chain = [...(ancestors(doc, leaf.id) ?? []), leaf];
        // a layer in a clipped group shows only on the clip's parts
        const clip = chain.filter((x): x is Extract<SkinLayer, { type: 'group' }> => x.type === 'group' && !!x.clip).flatMap((g) => [g.clip!.parts]);
        const path = leafPath(leaf, W, H);
        const box = drawnBox(leaf, W, H);
        if (!box) continue;
        const offs: Px[] = repeatOffsets(chain, W, H);
        const n = Math.max(4, Math.round(32 / Math.sqrt(offs.length)));
        const line = leaf.type === 'shape' && leaf.kind === 'line';
        if (line) ctx.lineWidth = Math.max((leaf.width ?? 0.005) * H, 1);
        for (const [ox, oy] of offs) {
          for (let iy = 0; iy < n; iy++) {
            for (let ix = 0; ix < n; ix++) {
              const x = box[0] + ((ix + 0.5) / n) * (box[2] - box[0]);
              const y = box[1] + ((iy + 0.5) / n) * (box[3] - box[1]);
              if (!(line ? ctx.isPointInStroke(path, x, y) : ctx.isPointInPath(path, x, y))) continue;
              const u = (x + ox) / W;
              const v = (y + oy) / H;
              if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
              const id = map.ids[Math.floor(v * map.h) * map.w + Math.floor(u * map.w)]!;
              const part = id >= 0 ? map.names[id]! : '(no part: never shows on the car)';
              if (id >= 0 && clip.some((ps) => !ps.includes(part))) continue;
              total++;
              counts.set(part, (counts.get(part) ?? 0) + 1);
            }
          }
        }
      }
      const parts = [...counts].sort((a, b) => b[1] - a[1]).map(([part, k]) => ({ part, share: round(k / total) }));
      out.push({ id: root.id, name: root.name, type: root.type, parts });
    }
    return out;
  }

  private async render(doc: SkinDoc, views: string[], width: number): Promise<unknown> {
    await this.c.fontsReady();
    const images: Array<{ view: string; width: number; height: number; bytes: Uint8Array }> = [];
    for (const view of views) {
      let w: number;
      let h: number;
      let px: Uint8Array;
      if (view === 'flat' || view === 'flat_mask') {
        w = Math.min(width, doc.width);
        h = Math.max(1, Math.round((w * doc.height) / doc.width));
        px = this.c.renderFlat(w, h, view === 'flat_mask');
      } else {
        w = Math.min(1280, Math.max(256, width));
        h = Math.round((w * 9) / 16);
        px = this.c.renderCar(view, w, h);
      }
      images.push({ view, width: w, height: h, bytes: await this.c.encodePng(px, w, h) });
    }
    return { images };
  }
}

function fail(message: string): never {
  throw new Error(message);
}
