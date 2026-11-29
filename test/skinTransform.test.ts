import { describe, expect, it } from 'vitest';
import type { SkinGroup, SkinShape } from '../src/skin/project';
import {
  boxCorners,
  insertPoint,
  layerBox,
  placement,
  pointNear,
  removePoint,
  resizeBox,
  rotateLayer,
  scaleLayer,
  segmentNear,
  setPlacement,
  setPoint,
} from '../src/skin/transform';

const W = 2000;
const H = 1000;
const mat = { color: '#000000', metallic: 0, roughness: 0 };
const base = { visible: true, locked: false, opacity: 1, type: 'shape' as const, material: mat };
// 200x100 px rectangle centred at (500, 500)
const rect = (rotation = 0): SkinShape => ({ ...base, id: 'l1', name: 'R', kind: 'rect', rotation, box: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 } });
const tri = (): SkinShape => ({ ...base, id: 'l2', name: 'P', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.3]] });
const close = (a: number[], b: number[], eps = 1e-6) => a.every((x, i) => Math.abs(x - b[i]!) < eps);

describe('skin transforms (image pixels)', () => {
  it('resizes a box from a corner, the opposite corner staying put', () => {
    const s = rect();
    resizeBox(s, 1, 1, [700, 650], false, W, H); // bottom-right from (600, 550) to (700, 650)
    expect(close(boxCorners(s, W, H)[0]!, [400, 450])).toBe(true);
    expect(close(boxCorners(s, W, H)[2]!, [700, 650])).toBe(true);
  });

  it('resizes a turned box in its own frame (edge handle moves one side only)', () => {
    const s = rect(Math.PI / 2); // on screen: 100 wide, 200 tall
    const before = boxCorners(s, W, H);
    // the box's right edge (+x in its frame) points down on screen; drag it 50 px further down
    resizeBox(s, 1, 0, [500, 650], false, W, H);
    expect(s.box!.w * W).toBeCloseTo(250);
    expect(s.box!.h * H).toBeCloseTo(100);
    const after = boxCorners(s, W, H);
    // the left edge (corners 0 and 3) did not move
    expect(close(after[0]!, before[0]!)).toBe(true);
    expect(close(after[3]!, before[3]!)).toBe(true);
  });

  it('keeps proportions from a corner with keep, and never goes below 1 px', () => {
    const s = rect();
    resizeBox(s, 1, 1, [800, 560], true, W, H); // width doubles to 400 -> height doubles to 200
    expect(s.box!.w * W).toBeCloseTo(400);
    expect(s.box!.h * H).toBeCloseTo(200);
    const t = rect();
    resizeBox(t, 1, 0, [0, 500], false, W, H); // past the opposite side
    expect(t.box!.w * W).toBeCloseTo(1);
  });

  it('rotates boxes about a pivot (rotation adds) and points about it', () => {
    const s = rect();
    rotateLayer(s, Math.PI / 2, [600, 500], W, H);
    expect(close([s.box!.x * W, s.box!.y * H], [600, 400])).toBe(true); // clockwise on screen: left -> up
    expect(s.rotation).toBeCloseTo(Math.PI / 2);
    const p = tri();
    rotateLayer(p, Math.PI, [300, 200], W, H);
    expect(close(p.points![0]!, [0.2, 0.3])).toBe(true);
  });

  it('scales groups uniformly, line widths included', () => {
    const line: SkinShape = { ...base, id: 'l3', name: 'L', kind: 'line', rotation: 0, points: [[0, 0], [0.1, 0]], width: 0.01 };
    const g: SkinGroup = { id: 'g', name: 'G', visible: true, locked: false, opacity: 1, type: 'group', open: true, children: [rect(), line] };
    scaleLayer(g, 2, 2, [0, 0], W, H);
    const r = g.children[0] as SkinShape;
    expect(close([r.box!.x, r.box!.y, r.box!.w, r.box!.h], [0.5, 1, 0.2, 0.2])).toBe(true);
    expect((g.children[1] as SkinShape).width).toBeCloseTo(0.02);
    expect(layerBox(g, W, H)).toEqual([0, 0, 1200, 1100]);
  });

  it('edits polygon points: move, insert on an edge, remove down to the minimum', () => {
    const p = tri(); // (200,100) (400,100) (400,300)
    expect(pointNear(p, [402, 98], 5, W, H)).toBe(1);
    expect(pointNear(p, [300, 300], 5, W, H)).toBeUndefined();
    const seg = segmentNear(p, [300, 103], 5, W, H)!;
    expect(seg.index).toBe(1);
    insertPoint(p, seg.index, seg.at, W, H);
    expect(p.points!.length).toBe(4);
    expect(close(p.points![1]!, [0.15, 0.1])).toBe(true);
    // the closing edge (last -> first) counts for polygons
    expect(segmentNear(p, [300, 200], 3, W, H)?.index).toBe(4);
    setPoint(p, 0, [0, 0], W, H);
    expect(p.points![0]).toEqual([0, 0]);
    expect(removePoint(p, 1)).toBe(true);
    expect(removePoint(p, 1)).toBe(false); // a polygon keeps 3
  });

  it('placement: exact position, size and rotation in document pixels', () => {
    const s = rect();
    expect(placement(s, W, H)).toEqual({ x: 500, y: 500, w: 200, h: 100, rot: 0 });
    setPlacement(s, 'x', 800, W, H);
    setPlacement(s, 'h', 300, W, H);
    setPlacement(s, 'rot', 30, W, H);
    const now = placement(s, W, H)!;
    expect(close([now.x, now.y, now.w, now.h, now.rot], [800, 500, 200, 300, 30])).toBe(true);
    const p = tri();
    setPlacement(p, 'w', 400, W, H); // bounds 200 wide -> 400, about the centre (300)
    expect(close(p.points!.map((q) => q[0] * W), [100, 500, 500])).toBe(true);
  });
});
