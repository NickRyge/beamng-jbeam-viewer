// Agent operations on a skin document (docs/agent-mcp.md): what the MCP tool `edit_skin` asks for, applied to a
// copy of the document and checked like a project file before the editor takes it (one undo step). Also the
// compact view of a document an agent reads. Pure: no vscode, no DOM.
import {
  findLayer,
  groupLayers,
  idMaker,
  parseSkinDoc,
  serializeSkinDoc,
  TEXT_DEFAULTS,
  ungroupLayers,
  withClipParts,
  walkLayers,
  type SkinDoc,
  type SkinGroup,
  type SkinLayer,
  type SkinMaterial,
} from './project';

/**
 * One operation. Layers are named by id; a layer made earlier in the same call can be named by the `ref` it was
 * given, written "$ref". Index 0 is the bottom of its list (drawn first); no index = the top.
 */
export type AgentOp =
  | { op: 'add'; layer: Record<string, unknown>; parent?: string | null; index?: number; ref?: string }
  | { op: 'update'; id: string; set: Record<string, unknown> }
  | { op: 'delete'; id: string }
  | { op: 'group'; ids: string[]; name?: string; ref?: string }
  | { op: 'ungroup'; id: string }
  | { op: 'move'; id: string; parent?: string | null; index?: number }
  | { op: 'rename'; id: string; name: string }
  | { op: 'background'; material: Partial<SkinMaterial> }
  /** the guide lines (they only help the user line things up; never exported) */
  | { op: 'guides'; set: Array<{ at: [number, number]; angle?: number }> };

export interface AgentOpsResult {
  /** the document after the operations (checked), to hand to the editor */
  doc: SkinDoc;
  /** ref -> id of the layers made */
  refs: Record<string, string>;
  /** ids of the layers made, in order (the editor selects them) */
  made: string[];
}

/** An operation that can't be done; nothing of the call is applied. */
export class AgentOpError extends Error {}

const DEFAULT_MATERIAL: SkinMaterial = { color: '#000000', metallic: 0, roughness: 0.5 };
const FORBIDDEN_SET = new Set(['id', 'type', 'children']);

/**
 * Apply operations to a copy of `doc`. Throws AgentOpError (with the operation's number) when one can't be done,
 * or when the result isn't a valid project (then the message is the project check's).
 */
export function applyAgentOps(doc: SkinDoc, ops: unknown): AgentOpsResult {
  if (!Array.isArray(ops) || !ops.length) throw new AgentOpError('ops: expected a non-empty list of operations');
  const d = structuredClone(doc);
  const next = idMaker(d);
  const refs: Record<string, string> = {};
  const made: string[] = [];
  const idOf = (x: unknown, i: number, what = 'id'): string => {
    if (typeof x !== 'string' || !x) throw new AgentOpError(`ops[${i}].${what}: expected a layer id`);
    const id = x.startsWith('$') ? refs[x.slice(1)] : x;
    if (!id) throw new AgentOpError(`ops[${i}].${what}: no layer was made with ref "${x.slice(1)}" before this operation`);
    if (!findLayer(d, id)) throw new AgentOpError(`ops[${i}].${what}: no layer "${x}"`);
    return id;
  };
  const listOf = (parent: unknown, i: number): SkinLayer[] => {
    if (parent === undefined || parent === null) return d.layers;
    const g = findLayer(d, idOf(parent, i, 'parent'))!.layer;
    if (g.type !== 'group') throw new AgentOpError(`ops[${i}].parent: "${String(parent)}" is not a group`);
    return g.children;
  };
  const place = (list: SkinLayer[], l: SkinLayer, index: unknown) => {
    const at = typeof index === 'number' && Number.isInteger(index) ? Math.max(0, Math.min(list.length, index)) : list.length;
    list.splice(at, 0, l);
  };
  ops.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new AgentOpError(`ops[${i}]: expected an object with "op"`);
    const o = raw as Record<string, unknown>;
    switch (o.op) {
      case 'add': {
        const l = completeLayer(o.layer, next, `ops[${i}].layer`);
        place(listOf(o.parent, i), l, o.index);
        made.push(l.id);
        if (typeof o.ref === 'string' && o.ref) refs[o.ref] = l.id;
        break;
      }
      case 'update': {
        const l = findLayer(d, idOf(o.id, i))!.layer;
        if (!o.set || typeof o.set !== 'object') throw new AgentOpError(`ops[${i}].set: expected an object of fields`);
        for (const [k, v] of Object.entries(o.set as Record<string, unknown>)) {
          if (FORBIDDEN_SET.has(k)) throw new AgentOpError(`ops[${i}].set.${k}: can't be changed (move layers with "move", groups with "group" / "ungroup")`);
          const cur = (l as unknown as Record<string, unknown>)[k];
          // a material (and its pattern's "to") is merged, so one field can change on its own; null removes a field
          if (v === null) delete (l as unknown as Record<string, unknown>)[k];
          else if (k === 'material' && v && typeof v === 'object' && cur && typeof cur === 'object') Object.assign(cur, v);
          // a clip's subparts (faces and steps, chosen by the user in the editor, shown to the agent only as counts) stay for the parts kept
          else if (k === 'clip' && v && typeof v === 'object' && !('faces' in v) && !('steps' in v) && cur && typeof cur === 'object' && ('faces' in cur || 'steps' in cur) && Array.isArray((v as { parts?: unknown }).parts))
            (l as unknown as Record<string, unknown>)[k] = withClipParts(cur as SkinGroup['clip'], structuredClone((v as { parts: string[] }).parts)) ?? structuredClone(v);
          else (l as unknown as Record<string, unknown>)[k] = structuredClone(v);
        }
        break;
      }
      case 'delete': {
        const f = findLayer(d, idOf(o.id, i))!;
        f.list.splice(f.index, 1);
        break;
      }
      case 'group': {
        if (!Array.isArray(o.ids) || !o.ids.length) throw new AgentOpError(`ops[${i}].ids: expected layer ids`);
        const ids = o.ids.map((x, k) => idOf(x, i, `ids[${k}]`));
        const gid = next();
        const id = groupLayers(d, ids, gid, typeof o.name === 'string' && o.name.trim() ? o.name.trim() : undefined);
        if (!id) throw new AgentOpError(`ops[${i}]: nothing to group`);
        made.push(id);
        if (typeof o.ref === 'string' && o.ref) refs[o.ref] = id;
        break;
      }
      case 'ungroup': {
        const id = idOf(o.id, i);
        if (findLayer(d, id)!.layer.type !== 'group') throw new AgentOpError(`ops[${i}].id: "${id}" is not a group`);
        ungroupLayers(d, [id]);
        break;
      }
      case 'move': {
        const id = idOf(o.id, i);
        const f = findLayer(d, id)!;
        const list = listOf(o.parent, i);
        // never into itself or a group inside it
        if (o.parent !== undefined && o.parent !== null) {
          const pid = idOf(o.parent, i, 'parent');
          if (pid === id || (f.layer.type === 'group' && [...walkLayers(f.layer.children)].some((w) => w.layer.id === pid))) {
            throw new AgentOpError(`ops[${i}].parent: a group can't go inside itself`);
          }
        }
        f.list.splice(f.index, 1);
        place(list, f.layer, o.index);
        break;
      }
      case 'rename': {
        if (typeof o.name !== 'string' || !o.name.trim()) throw new AgentOpError(`ops[${i}].name: expected a name`);
        findLayer(d, idOf(o.id, i))!.layer.name = o.name.trim();
        break;
      }
      case 'background': {
        if (!o.material || typeof o.material !== 'object') throw new AgentOpError(`ops[${i}].material: expected a material`);
        d.background = { ...d.background, ...(o.material as Partial<SkinMaterial>) };
        break;
      }
      case 'guides': {
        if (!Array.isArray(o.set)) throw new AgentOpError(`ops[${i}].set: expected a list of guides [{at: [u, v], angle}]`);
        d.guides = (o.set as Array<Record<string, unknown>>).map((g, k) => ({ id: `g${k + 1}`, at: g?.at as [number, number], angle: (g?.angle ?? 0) as number }));
        break;
      }
      default:
        throw new AgentOpError(`ops[${i}].op: "${String(o.op)}" is not an operation (add, update, delete, group, ungroup, move, rename, background, guides)`);
    }
  });
  const checked = parseSkinDoc(serializeSkinDoc(d));
  if ('error' in checked) throw new AgentOpError(`the result is not a valid skin: ${checked.error}`);
  // the check drops what it doesn't know (and fills defaults): the editor gets exactly what a save would keep
  return { doc: { ...checked.doc, name: doc.name }, refs, made };
}

/** A new layer from what the agent gave: id, name, flags and material filled in (checked later with the rest). */
function completeLayer(raw: unknown, next: () => string, where: string): SkinLayer {
  if (!raw || typeof raw !== 'object') throw new AgentOpError(`${where}: expected a layer object`);
  const o = { ...(raw as Record<string, unknown>) };
  if (o.type !== 'shape' && o.type !== 'text' && o.type !== 'group') throw new AgentOpError(`${where}.type: expected "shape", "text" or "group" (pictures are placed by the user)`);
  const id = next();
  const base = { visible: true, locked: false, opacity: 1, ...o, id };
  if (o.type === 'group') {
    const children = Array.isArray(o.children) ? o.children.map((c, k) => completeLayer(c, next, `${where}.children[${k}]`)) : [];
    return { name: 'Group', open: true, ...base, children } as SkinGroup;
  }
  const material = { ...DEFAULT_MATERIAL, ...((o.material as Partial<SkinMaterial> | undefined) ?? {}) };
  if (o.type === 'text') {
    const text = typeof o.text === 'string' ? o.text : '';
    return { name: text.split('\n')[0]?.trim() || 'Text', ...TEXT_DEFAULTS, rotation: 0, box: { x: 0.5, y: 0.5, w: 0.1, h: 0.05 }, ...base, material } as unknown as SkinLayer;
  }
  const kind = typeof o.kind === 'string' ? o.kind : 'rect';
  const label = kind[0]!.toUpperCase() + kind.slice(1);
  return { name: `${label} ${id.replace(/^l/, '')}`, rotation: 0, ...base, material } as unknown as SkinLayer;
}

const round = (v: number) => Math.round(v * 1e5) / 1e5;

/** A document's layers as an agent reads them: the project JSON with numbers rounded (fewer tokens, same meaning). */
export function agentView(layers: SkinLayer[]): unknown {
  // a clip's subparts are long lists of skin points: the agent sees how many per part, not the points
  return JSON.parse(
    JSON.stringify(layers, (k, v: unknown) =>
      k === 'faces' && v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v as Record<string, number[]>).map(([p, pts]) => [p, `subpart: ${pts.length / 2} triangles chosen in the editor`]))
        : k === 'steps' && v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v as Record<string, unknown[]>).map(([p, l]) => [p, `subpart: ${l.length} lasso/brush steps drawn in the editor`]))
          : typeof v === 'number'
          ? round(v)
          : v,
    ),
  );
}

/** Every layer id with its path of group names, for a quick overview ("Left side / Door FL / POLITI"). */
export function layerOutline(doc: SkinDoc): Array<{ id: string; path: string; type: string }> {
  const out: Array<{ id: string; path: string; type: string }> = [];
  const visit = (ls: SkinLayer[], at: string) => {
    for (let i = ls.length - 1; i >= 0; i--) {
      const l = ls[i]!;
      const p = at ? `${at} / ${l.name}` : l.name;
      out.push({ id: l.id, path: p, type: l.type === 'shape' ? l.kind : l.type });
      if (l.type === 'group') visit(l.children, p);
    }
  };
  visit(doc.layers, '');
  return out;
}
