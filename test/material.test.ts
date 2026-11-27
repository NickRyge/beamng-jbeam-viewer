import { describe, expect, it } from 'vitest';
import { MaterialIndex } from '../src/material/MaterialIndex';
import { VirtualFS } from '../src/vfs/VirtualFS';
import { MemorySource } from './helpers/MemorySource';

const MATERIALS = {
  // the real etk800 body: "translucent" but blend op None -> opaque
  etk800: { name: 'etk800', mapTo: 'etk800', class: 'Material', translucent: true, translucentBlendOp: 'None', Stages: [{ colorMap: 'vehicles/car/car_d.dds' }, {}, {}, {}] },
  glass: { name: 'glass', mapTo: 'glass', class: 'Material', version: 1.5, translucent: true, translucentBlendOp: 'PreMulAlpha', Stages: [{ opacityMap: '/vehicles/car/glass_o.data.png' }, {}, {}, {}] },
  oldglass: { name: 'oldglass', mapTo: 'oldglass', class: 'Material', translucent: true, Stages: [{}, {}, {}, {}] },
  zglass: { name: 'zglass', mapTo: 'zglass', class: 'Material', translucent: true, translucentZWrite: true, translucentBlendOp: 'PreMulAlpha', Stages: [{}] },
  sticker: { name: 'sticker', mapTo: 'sticker_slot', class: 'Material', materialTag0: 'beamng', materialTag1: 'decal', Stages: [{ baseColorMap: '@rendertarget' }] },
  notamaterial: { class: 'PostEffect' },
};

function index(): MaterialIndex {
  return new MaterialIndex(
    new VirtualFS([
      new MemorySource('game', 'game', 0, {
        'vehicles/car/main.materials.json': JSON.stringify(MATERIALS),
        'vehicles/car/car_d.dds': 'x',
        'vehicles/car/glass_o.data.DDS': 'x', // referenced as .png, shipped as .DDS
      }),
    ]),
  );
}

describe('MaterialIndex', () => {
  it('treats "translucent" with blend op None as opaque, honours zWrite', async () => {
    const ns = [await index().namespace('car')];
    expect(MaterialIndex.find('etk800', ns)!.translucent).toBe(false);
    expect(MaterialIndex.find('glass', ns)!.translucent).toBe(true);
    expect(MaterialIndex.find('oldglass', ns)!.translucent).toBe(true); // default blend op blends
    expect(MaterialIndex.find('zglass', ns)).toMatchObject({ translucent: true, zWrite: true });
  });

  it('resolves legacy colorMap and .png references to shipped .dds files; skips render targets', async () => {
    const ns = await index().namespace('car');
    const find = (n: string) => MaterialIndex.find(n, [ns])!;
    expect(find('etk800').maps.baseColor).toBe('/vehicles/car/car_d.dds');
    expect(find('glass').maps.opacity).toBe('/vehicles/car/glass_o.data.dds');
    expect(find('sticker_slot')).toMatchObject({ decal: true, maps: {} });
    expect(ns.missingTextures).toEqual([]);
    expect(find('notamaterial')).toBeUndefined();
  });
});
