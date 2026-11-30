import { describe, expect, it } from 'vitest';
import { blankSkin, parseSkinDoc, serializeSkinDoc, type SkinDoc, type SkinLayer } from '../src/skin/project';
import { extentBox, layerBox, rotateLayer, scaleLayer, translateLayer } from '../src/skin/transform';

const W = 8192;
const H = 4096;
// one police tick: 35 px wide, repeated 25 times every 59.3 px (measured 2026-11-30)
const tick = (): SkinLayer => ({
  id: 't',
  name: 'Tick',
  visible: true,
  locked: false,
  opacity: 1,
  type: 'shape',
  kind: 'rect',
  rotation: 0,
  box: { x: 1371.5 / W, y: 600 / H, w: 35 / W, h: 120 / H },
  material: { color: '#000714', metallic: 0.08, roughness: 0.48 },
  repeat: { count: 25, step: [59.3 / W, 0] },
});

describe('skin repeat (S4c)', () => {
  it('round-trips a repeat; reports bad ones', () => {
    const doc: SkinDoc = { ...blankSkin('etk800'), layers: [tick()] };
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    const bad = (repeat: unknown) => parseSkinDoc(JSON.stringify({ ...doc, layers: [{ ...doc.layers[0], repeat }] }));
    expect(bad({ count: 0, step: [0, 0] })).toMatchObject({ error: expect.stringContaining('.repeat') });
    expect(bad({ count: 2.5, step: [0, 0] })).toMatchObject({ error: expect.stringContaining('.repeat') });
    expect(bad({ count: 3, step: [0] })).toMatchObject({ error: expect.stringContaining('.repeat') });
  });

  it('the extent covers every copy; the layer box is the original only', () => {
    const l = tick();
    expect(layerBox(l, W, H)!.map(Math.round)).toEqual([1354, 540, 1389, 660]);
    // the last tick ends at 1389 + 24 * 59.3 = 2812 (the measured row ends at 2813)
    expect(extentBox(l, W, H)!.map(Math.round)).toEqual([1354, 540, 2812, 660]);
    expect(extentBox({ ...l, repeat: undefined } as SkinLayer, W, H)).toEqual(layerBox(l, W, H));
  });

  it('the step turns and scales with the layer, and stays put when it moves', () => {
    let l = tick();
    translateLayer(l, 100, 0, W, H);
    expect(l.repeat!.step).toEqual([59.3 / W, 0]);
    l = tick();
    rotateLayer(l, Math.PI / 2, [0, 0], W, H); // a quarter turn: the row now runs downwards, same spacing in pixels
    expect(l.repeat!.step[0] * W).toBeCloseTo(0);
    expect(l.repeat!.step[1] * H).toBeCloseTo(59.3);
    l = tick();
    scaleLayer(l, 2, 2, [0, 0], W, H);
    expect(l.repeat!.step[0] * W).toBeCloseTo(118.6);
  });
});
