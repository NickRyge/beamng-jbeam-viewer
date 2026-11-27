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
  // shaped like the police mod's etk800.skin.politi_patrol: 2 active layers, livery on UV set 1
  'car.skin.politi': {
    name: 'car.skin.politi',
    mapTo: 'car.skin.politi',
    class: 'Material',
    version: 1.5,
    activeLayers: 2,
    Stages: [
      { baseColorMap: 'vehicles/car/car_d.dds', roughnessFactor: 1 },
      { diffuseMapUseUV: 1, metallicMapUseUV: 1, roughnessFactor: 0.7, baseColorMap: 'vehicles/car/car_d.dds', opacityMap: '/vehicles/car/glass_o.data.png' },
      {},
      {},
    ],
  },
  single: { name: 'single', mapTo: 'single', class: 'Material', activeLayers: 1, Stages: [{}, { baseColorMap: 'vehicles/car/car_d.dds' }] },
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

  it('reads stage 1 of layered materials (skin liveries) with per-map UV sets', async () => {
    const ns = [await index().namespace('car')];
    const skin = MaterialIndex.find('car.skin.politi', ns)!;
    expect(skin.layer2).toEqual({
      maps: { baseColor: '/vehicles/car/car_d.dds', opacity: '/vehicles/car/glass_o.data.dds' },
      uv: { baseColor: 1, metallic: 1 },
      baseColorFactor: [1, 1, 1, 1],
      roughnessFactor: 0.7,
      metallicFactor: undefined,
    });
    expect(skin.uv).toEqual({});
    // activeLayers 1: stage 1 is ignored even if it has maps
    expect(MaterialIndex.find('single', ns)!.layer2).toBeUndefined();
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
