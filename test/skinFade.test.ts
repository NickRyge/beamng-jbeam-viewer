import { describe, expect, it } from 'vitest';
import { blankSkin, fadeAt, formatStops, parseSkinDoc, parseStops, serializeSkinDoc, type SkinDoc, type SkinLayer } from '../src/skin/project';
import { rotateLayer, scaleLayer, translateLayer } from '../src/skin/transform';

// the police skin's tick rows, measured 2026-11-30 (25 ticks, opacity per tick 0.99 .. 0.06): six stops fit within 0.017
const TICKS = '0:99.5 21.4:96 41.6:88 61.8:75 82:57 100:0';
const measured: Array<[number, number]> = [
  [1371, 0.99], [1491, 0.98], [1610, 0.97], [1729, 0.94], [1847, 0.91], [1966, 0.88], [2085, 0.83], [2203, 0.78],
  [2322, 0.72], [2441, 0.65], [2559, 0.57], [2619, 0.44], [2678, 0.3], [2737, 0.17], [2797, 0.06],
];

describe('skin fades (S4b)', () => {
  it('reads and writes stops; the opacity between them is linear and holds past the ends', () => {
    const s = parseStops('100:0, 0:100 50%:80%')!;
    expect(s).toEqual([[0, 1], [0.5, 0.8], [1, 0]]);
    expect(formatStops(s)).toBe('0:100 50:80 100:0');
    expect(parseStops('0:100')).toBeUndefined();
    expect(parseStops('a:b c:d')).toBeUndefined();
    expect(parseStops('0:150 120:-5')).toEqual([[0, 1], [1, 0]]); // clamped
    expect(fadeAt(s, -1)).toBe(1);
    expect(fadeAt(s, 0.25)).toBeCloseTo(0.9);
    expect(fadeAt(s, 2)).toBe(0);
  });

  it('six stops reproduce the measured tick-row fade within 0.02', () => {
    const stops = parseStops(TICKS)!;
    const x0 = 1354;
    const x1 = 2824;
    for (const [x, o] of measured) expect(Math.abs(fadeAt(stops, (x - x0) / (x1 - x0)) - o)).toBeLessThan(0.02);
  });

  it('round-trips a fade on any layer; reports bad ones', () => {
    const fade = { from: [0.1, 0.2] as [number, number], to: [0.4, 0.2] as [number, number], stops: parseStops(TICKS)! };
    const doc: SkinDoc = {
      ...blankSkin('etk800'),
      layers: [
        { id: 'g', name: 'Ticks', visible: true, locked: false, opacity: 1, type: 'group', open: true, fade, children: [] },
        { id: 'r', name: 'R', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 }, material: { color: '#000714', metallic: 0, roughness: 0 }, fade },
      ],
    };
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    const bad = (f: unknown) => parseSkinDoc(JSON.stringify({ ...doc, layers: [{ ...doc.layers[1], fade: f }] }));
    expect(bad({ ...fade, from: [0] })).toMatchObject({ error: expect.stringContaining('.fade') });
    expect(bad({ ...fade, stops: [[0, 1]] })).toMatchObject({ error: expect.stringContaining('fade.stops') });
    expect(bad({ ...fade, stops: [[0, 1], [1, 2]] })).toMatchObject({ error: expect.stringContaining('fade.stops') });
  });

  it('a fade moves, turns and scales with its layer (and a group with its children)', () => {
    const W = 2000;
    const H = 1000;
    const r = (): SkinLayer => ({ id: 'r', name: 'R', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 }, material: { color: '#000714', metallic: 0, roughness: 0 }, fade: { from: [0.45, 0.5], to: [0.55, 0.5], stops: [[0, 1], [1, 0]] } });
    let l = r();
    translateLayer(l, 100, 50, W, H);
    expect(l.fade!.from).toEqual([0.5, 0.55]);
    l = r();
    rotateLayer(l, Math.PI, [1000, 500], W, H); // half a turn about the centre: the ends swap places
    expect(l.fade!.from[0]).toBeCloseTo(0.55);
    expect(l.fade!.to[0]).toBeCloseTo(0.45);
    l = r();
    scaleLayer(l, 2, 2, [1000, 500], W, H);
    expect(l.fade!.from[0]).toBeCloseTo(0.4);
    const g: SkinLayer = { id: 'g', name: 'G', visible: true, locked: false, opacity: 1, type: 'group', open: true, children: [r()], fade: { from: [0, 0], to: [0.1, 0], stops: [[0, 1], [1, 0]] } };
    translateLayer(g, 200, 0, W, H);
    expect(g.fade!.from).toEqual([0.1, 0]);
    expect((g as { children: SkinLayer[] }).children[0]!.fade!.from).toEqual([0.55, 0.5]);
  });
});
