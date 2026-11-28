import { describe, expect, it } from 'vitest';
import { nodePosition, type Vec3 } from '../src/jbeam/math/nodeTransform';
import { findNodeRows, formatCoord, lockReason, planNodeMoves, solveWritten } from '../src/edit/nodeEdit';
import { CAR } from './helpers/fixtureCar';

describe('node write-back', () => {
  it('finds node rows and the spans of their coordinates in the current text', () => {
    const r = findNodeRows(CAR, 'rack');
    if ('error' in r) throw new Error(r.error);
    const r2 = r.rows.get('r2')!;
    expect(r2.cells.map((c) => c.value)).toEqual([1, 0, 1]);
    expect(r2.cells.map((c) => CAR.slice(c.start, c.end))).toEqual(['1', '0', '1']);
    expect(CAR.slice(r2.cells[0].start - 6, r2.cells[2].end + 1)).toBe('"r2", 1, 0, 1]');
    expect(lockReason(r2)).toBeUndefined();
    expect('error' in findNodeRows(CAR, 'nope')).toBe(true);
  });

  it('respects the header column order and locks variables', () => {
    const text = `{"p": {"slotType": "main", "nodes": [["posZ", "id", "posY", "posX"], [3, "a", 2, 1], [0, "b", "$y", 0]]}}`;
    const r = findNodeRows(text, 'p');
    if ('error' in r) throw new Error(r.error);
    expect(r.rows.get('a')!.cells.map((c) => c.value)).toEqual([1, 2, 3]);
    expect(lockReason(r.rows.get('b'))).toMatch(/variables/);
    expect(lockReason(undefined)).toMatch(/not in the part text/);
    expect(findNodeRows('{"p": {"slotType": "main", "nodes": [["id"', 'p')).toEqual({ error: 'the file has a syntax error' });
  });

  it('inverts inherited slot transforms (offset mirrored by X side, rotate, move)', () => {
    const cases: Array<[Record<string, unknown>, Vec3, Vec3]> = [
      [{}, [0.2, 0, 0], [0.5, 1, 2]],
      [{ nodeOffset: { x: 0.5, y: 0, z: 0.1 } }, [0.2, 0, 0], [0.9, 0.3, 0.4]],
      [{ nodeOffset: { x: 0.5, y: 0, z: 0 } }, [-0.2, 0, 0], [-0.9, 0.3, 0.4]], // left side: offset mirrored
      [{ nodeRotate: { x: 10, y: 20, z: 30 }, nodeMove: { x: 0.1, y: -0.2, z: 0.3 } }, [0.3, 0.1, 1], [0.5, -0.2, 1.4]],
      [{ nodeRotate1: { x: 0, y: 0, z: 90, px: 1, py: 0, pz: 0 }, nodeOffset2: { x: 0.2, y: 0, z: 0 } }, [0.4, 0.2, 0.5], [0.1, 0.9, 0.6]],
    ];
    for (const [ops, written, target] of cases) {
      const w = solveWritten(ops, written, target)!;
      expect(w, JSON.stringify(ops)).toBeDefined();
      const p = nodePosition(ops, ...w);
      for (let k = 0; k < 3; k++) expect(p[k]).toBeCloseTo(target[k]!, 6);
    }
  });

  it('plans text edits from a drag delta, relative to the numbers in the current text', () => {
    const plan = planNodeMoves(CAR, 'rack', [{ id: 'r2', ops: { nodeOffset: { x: 0.5, y: 0, z: 0 } }, delta: [0.25, 0, -0.5] }]);
    if ('error' in plan) throw new Error(plan.error);
    // only the changed cells; offsets don't matter for a pure translation
    expect(plan.edits.map((e) => [CAR.slice(e.start, e.end), e.text])).toEqual([['1', '1.25'], ['1', '0.5']]);
    const locked = planNodeMoves(CAR.replace('["r2", 1, 0, 1]', '["r2", "$x", 0, 1]'), 'rack', [{ id: 'r2', ops: {}, delta: [1, 0, 0] }]);
    expect(locked).toEqual({ error: 'r2: its position uses $variables or expressions' });
  });

  it('formats numbers compactly', () => {
    expect([1, 0.5, -0.25, 1.23456, -0.00001, 2.1].map(formatCoord)).toEqual(['1', '0.5', '-0.25', '1.2346', '0', '2.1']);
  });
});
