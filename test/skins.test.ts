import { describe, expect, it } from 'vitest';
import { collectSkins, skinCandidates } from '../src/jbeam/assemble/skins';
import { MaterialIndex } from '../src/material/MaterialIndex';
import { MeshIndex } from '../src/mesh/MeshIndex';
import { SceneAssets } from '../src/scene/SceneAssets';
import { VirtualFS } from '../src/vfs/VirtualFS';
import { MemorySource } from './helpers/MemorySource';

describe('collectSkins (licenseplatesSkins.lua rules)', () => {
  it('paint_design globalSkin -> "skin" slot; skin_* skinName -> that slot', () => {
    const skins = collectSkins([
      { partName: 'etk800', slotType: 'main', globalSkin: 'dynamicTextures' },
      { partName: 'etk800_skin_politi', slotType: 'paint_design', globalSkin: 'politi_patrol' },
      { partName: 'etk800_gauges_metric', slotType: 'skin_gauges', skinName: 'metric' },
      { partName: 'etk800_interior_beige', slotType: ['skin_interior'], skinName: 'beige' },
      { partName: 'typed', slotType: 'skin_seats', skinType: 'skin_custom', skinName: 'red' },
      { partName: 'not_a_skin', slotType: 'etk800_hood' },
    ]);
    expect(skins).toEqual([
      // the paint_design skin wins over the main part's global skin
      { slot: 'skin', name: 'politi_patrol', partName: 'etk800_skin_politi' },
      { slot: 'skin_gauges', name: 'metric', partName: 'etk800_gauges_metric' },
      { slot: 'skin_interior', name: 'beige', partName: 'etk800_interior_beige' },
      { slot: 'skin_custom', name: 'red', partName: 'typed' },
    ]);
    expect(skinCandidates('etk800', skins)[0]).toBe('etk800.skin.politi_patrol');
  });
});

describe('skin material resolution', () => {
  it('uses M.<slot>.<name> from any *materials.json, incl. through glowMap; falls back to M', async () => {
    const mats = (entries: Record<string, object>) => JSON.stringify(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, { name: k, mapTo: k, class: 'Material', Stages: [{}], ...v }])));
    const vfs = new VirtualFS([
      new MemorySource('game', 'game', 0, {
        'vehicles/car/main.materials.json': mats({ car: {}, car_lights: {}, car_gauges: {} }),
        'vehicles/car/car.jbeam': '{}',
      }),
      new MemorySource('mod', 'workspace', 100, {
        // a modder's own file name and folder
        'vehicles/car/politi/skin/whatever_skin.materials.json': mats({ 'car.skin.politi': {}, 'car_lights.skin.politi': {}, 'car_gauges.skin_gauges.metric': {} }),
      }),
    ]);
    const assets = new SceneAssets(vfs, new MeshIndex(vfs), new MaterialIndex(vfs));
    await assets.prepare('car');
    assets.setGlowMap(new Map([['car_signal', { off: 'car_lights' }]]));
    assets.setSkins([
      { slot: 'skin', name: 'politi', partName: 'p' },
      { slot: 'skin_gauges', name: 'metric', partName: 'g' },
    ]);
    expect(assets.effectiveName('car')).toBe('car.skin.politi');
    expect(assets.effectiveName('car_gauges')).toBe('car_gauges.skin_gauges.metric');
    expect(assets.effectiveName('car_signal')).toBe('car_lights.skin.politi'); // glowMap, then skinned
    expect(assets.effectiveName('unskinned')).toBe('unskinned');
    expect(assets.material('car')!.name).toBe('car.skin.politi');
  });
});
