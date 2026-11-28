/**
 * Writing node positions back into jbeam text (docs/editor-spec.md §5). Pure, no vscode.
 *
 * - findNodeRows: the node rows of one part in the CURRENT text (editor buffer), with the spans of
 *   their posX/posY/posZ cells. Column order comes from the section header, like tableSchema.
 * - solveWritten: which written numbers put a node at a final position, inverting the inherited
 *   slot transforms (nodeRotate / nodeOffset with X mirroring / nodeMove) against the real forward
 *   function, so any combination works.
 * - formatCoord: compact, stable number text.
 */
import { nodePosition, type Vec3 } from '../jbeam/math/nodeTransform';
import { isParseFailure, parseSjsonAt, type ArraySpans } from '../jbeam/parse/sjson';
import { skimJbeam } from '../jbeam/parse/skim';
import type { JDict } from '../jbeam/util/jtable';

export interface Cell {
  start: number;
  end: number;
  value: unknown;
}

export interface NodeRow {
  id: string;
  /** posX, posY, posZ cells */
  cells: [Cell, Cell, Cell];
}

export type FindResult = { rows: Map<string, NodeRow> } | { error: string };

/** Node rows of part `partName` in `text`, by node id (the first row wins for duplicate ids). */
export function findNodeRows(text: string, partName: string): FindResult {
  const skim = skimJbeam(text);
  if (skim.failed) return { error: 'the file has a syntax error' };
  const part = skim.parts.find((p) => p.name === partName);
  if (!part) return { error: `part "${partName}" is not in this file` };
  let parsed;
  try {
    parsed = parseSjsonAt(text, part.start);
  } catch (e) {
    return { error: isParseFailure(e) ? 'the part does not parse' : String(e) };
  }
  const obj = parsed.value as JDict | undefined;
  const nodes = obj?.nodes;
  if (!Array.isArray(nodes) || !Array.isArray(nodes[0])) return { error: `part "${partName}" has no nodes table` };
  const header = nodes[0] as unknown[];
  const idCol = header.indexOf('id');
  const cols = ['posX', 'posY', 'posZ'].map((c) => header.indexOf(c));
  if (idCol < 0 || cols.some((c) => c < 0)) return { error: 'the nodes header has no id/posX/posY/posZ' };
  const rows = new Map<string, NodeRow>();
  for (let k = 1; k < nodes.length; k++) {
    const row = nodes[k];
    if (!Array.isArray(row)) continue;
    const id = row[idCol];
    if ((typeof id !== 'string' && typeof id !== 'number') || rows.has(String(id))) continue;
    const sp = parsed.spans.get(row) as ArraySpans | undefined;
    if (!sp || cols.some((c) => !sp.items[c])) continue;
    const cell = (c: number): Cell => ({ start: sp.items[c]!.start, end: sp.items[c]!.end, value: row[c] });
    rows.set(String(id), { id: String(id), cells: [cell(cols[0]!), cell(cols[1]!), cell(cols[2]!)] });
  }
  return { rows };
}

/** Why a row's position can't be written (undefined = editable). */
export function lockReason(row: NodeRow | undefined): string | undefined {
  if (!row) return 'its row is not in the part text (from a $component or another part?)';
  if (row.cells.some((c) => typeof c.value !== 'number')) return 'its position uses $variables or expressions';
  return undefined;
}

/**
 * Written coordinates that land the node at `target`, starting from `written`. The forward transform
 * is affine except where nodeOffset mirrors across x = 0, so a few Newton steps with a finite-difference
 * Jacobian settle it. Undefined if no exact solution (e.g. the target needs the node to cross the centre
 * line while its offset mirrors).
 */
export function solveWritten(ops: JDict, written: Vec3, target: Vec3): Vec3 | undefined {
  const f = (w: Vec3) => nodePosition(ops, w[0], w[1], w[2]);
  let w: Vec3 = [...written];
  for (let iter = 0; iter < 6; iter++) {
    const p = f(w);
    const r: Vec3 = [target[0] - p[0], target[1] - p[1], target[2] - p[2]];
    if (Math.hypot(...r) < 1e-7) return w;
    // Jacobian columns (exact for the affine pieces); step away from 0 so the X sign doesn't flip
    const h = 1e-3;
    const J = [0, 1, 2].map((a) => {
      const d: Vec3 = [...w];
      d[a] = d[a]! + (a === 0 && w[0] < 0 ? -h : h);
      const q = f(d);
      const s = a === 0 && w[0] < 0 ? -h : h;
      return [(q[0] - p[0]) / s, (q[1] - p[1]) / s, (q[2] - p[2]) / s];
    });
    const dw = solve3(J, r);
    if (!dw) return undefined;
    w = [w[0] + dw[0], w[1] + dw[1], w[2] + dw[2]];
  }
  const p = f(w);
  return Math.hypot(target[0] - p[0], target[1] - p[1], target[2] - p[2]) < 1e-5 ? w : undefined;
}

/** Solve [c0 c1 c2] x = r (columns). */
function solve3(c: number[][], r: Vec3): Vec3 | undefined {
  const [a, b, d] = c as [number[], number[], number[]];
  const det = (x: number[], y: number[], z: number[]) =>
    x[0]! * (y[1]! * z[2]! - y[2]! * z[1]!) - y[0]! * (x[1]! * z[2]! - x[2]! * z[1]!) + z[0]! * (x[1]! * y[2]! - x[2]! * y[1]!);
  const D = det(a, b, d);
  if (Math.abs(D) < 1e-12) return undefined;
  return [det(r, b, d) / D, det(a, r, d) / D, det(a, b, r) / D];
}

/** Up to 4 decimals, no trailing zeros, no "-0". */
export function formatCoord(v: number): string {
  let s = v.toFixed(4).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  if (s === '-0') s = '0';
  return s;
}

export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

export interface NodeMove {
  id: string;
  /** the node's inherited ops (JNode.ops) */
  ops: JDict;
  /**
   * How far the user dragged it (final space). Applied to the numbers in the CURRENT text, so a move
   * made before the last live update arrived still lands where the user dragged relative to the row.
   */
  delta: Vec3;
}

/** Text edits that move `moves` (all in part `partName`) to their final positions, or why not. */
export function planNodeMoves(text: string, partName: string, moves: NodeMove[]): { edits: TextEdit[] } | { error: string } {
  const found = findNodeRows(text, partName);
  if ('error' in found) return found;
  const edits: TextEdit[] = [];
  for (const m of moves) {
    const row = found.rows.get(m.id);
    const why = lockReason(row);
    if (why) return { error: `${m.id}: ${why}` };
    const written = row!.cells.map((c) => c.value as number) as Vec3;
    const now = nodePosition(m.ops, written[0], written[1], written[2]);
    const w = solveWritten(m.ops, written, [now[0] + m.delta[0], now[1] + m.delta[1], now[2] + m.delta[2]]);
    if (!w) return { error: `${m.id}: no written position reaches that point (its slot offset mirrors across the centre line)` };
    row!.cells.forEach((c, k) => {
      const t = formatCoord(w[k]!);
      if (Number(t) !== c.value) edits.push({ start: c.start, end: c.end, text: t });
    });
  }
  return { edits };
}

/** Focus nodes that can't be moved, with the reason (text = current file text; undefined = unreadable). */
export function lockedNodes(text: string | undefined, partName: string, nodes: Array<[number, string]>, readOnly: string | undefined): Array<{ node: number; reason: string }> {
  if (readOnly) return nodes.map(([node]) => ({ node, reason: readOnly }));
  const found = text === undefined ? { error: 'the file could not be read' } : findNodeRows(text, partName);
  if ('error' in found) return nodes.map(([node]) => ({ node, reason: found.error }));
  const out: Array<{ node: number; reason: string }> = [];
  for (const [node, id] of nodes) {
    const why = lockReason(found.rows.get(id));
    if (why) out.push({ node, reason: why });
  }
  return out;
}
