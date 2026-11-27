// Always-on webview test with a tiny synthetic vehicle (no game needed): exercises every message
// type and UI path so a crash in the webview fails `npm test`.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, type HostToWebview, type MeshDataMsg } from '../../src/protocol/messages';
import { findBrowser, WebviewHarness } from './harness';

function cube(key: string, material: string, origin: [number, number, number]): MeshDataMsg {
  const p = [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1].map((v) => v * 0.2);
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) p[i + k]! += origin[k]!;
  const idx = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0];
  return {
    key,
    positions: Float32Array.from(p),
    normals: new Float32Array(0), // exercise computeVertexNormals
    uvs: Float32Array.from({ length: 16 }, (_, i) => (i % 2 ? 0 : 1)),
    indices: Uint32Array.from(idx),
    groups: [{ start: 0, count: idx.length, material }],
    origin,
  };
}

const MESSAGES: HostToWebview[] = [
  {
    type: 'vehicle/show',
    version: PROTOCOL_VERSION,
    vehicle: { model: 'fixture', config: '/vehicles/fixture/a.pc', configCount: 1, jbeamCount: 1, sources: ['test'] },
  },
  {
    type: 'vehicle/loaded',
    version: PROTOCOL_VERSION,
    data: {
      mainPartName: 'car',
      tree: {
        id: 'main', path: '/', chosenPartName: 'car', partPath: '/car', decisionMethod: 'main',
        partSrc: { vpath: '/vehicles/fixture/car.jbeam', line: 1, col: 2 },
        children: [{ id: 'car_wheel', path: '/car_wheel/', chosenPartName: 'wheel', partPath: '/car_wheel/wheel', decisionMethod: 'default', children: [] }],
      },
      wireframe: {
        partPaths: ['/car', '/car_wheel/wheel'],
        srcs: [{ vpath: '/vehicles/fixture/car.jbeam', line: 3, col: 4 }],
        nodeIds: ['a', 'b', 'c', 'd'],
        nodePos: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
        nodePart: [0, 0, 1, 1],
        nodeSrc: [0, 0, 0, -1],
        beamA: [0, 1, 2],
        beamB: [1, 2, 3],
        beamPart: [0, 0, 1],
        beamSrc: [0, -1, 0],
      },
      flexbodies: [
        { mesh: 'body', meshKey: 'f.cdae#body', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], partPath: '/car', materialOverride: [], shownInGame: true },
        { mesh: 'ghost', meshKey: 'f.cdae#body', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1], partPath: '/car', materialOverride: [['paint', 'glass']], shownInGame: false },
        { mesh: 'missing', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], partPath: '/car', materialOverride: [], shownInGame: true },
      ],
      props: [
        { func: 'steering', mesh: 'steer', meshKey: 'f.cdae#steer', targetPos: [0.5, 0.5, 0.5], partPath: '/car_wheel/wheel', materialOverride: [] },
        { func: 'steering', mesh: 'steer', meshKey: 'f.cdae#steer', partPath: '/car', materialOverride: [] },
        { func: 'lowbeam', mesh: 'SPOTLIGHT', targetPos: [0, -1, 0.5], light: { kind: 'spot', innerAngle: 40, outerAngle: 45, range: 10, color: [1, 1, 0.8] }, partPath: '/car', materialOverride: [] },
      ],
      paints: [{ baseColor: [0.8, 0.1, 0.1, 1] }],
      diagnostics: [{ severity: 'warning', message: 'fixture warning', src: { vpath: '/vehicles/fixture/car.jbeam', line: 0, col: 0 } }],
      timings: { index: 1 },
    },
  },
  { type: 'mesh/data', mesh: cube('f.cdae#body', 'paint', [0, 0, 0]) },
  { type: 'mesh/data', mesh: cube('f.cdae#steer', 'unknown_mat', [0.2, 0.2, 0.2]) },
  {
    type: 'materials',
    materials: {
      paint: { name: 'paint', maps: { baseColor: '/vehicles/fixture/paint.dds' }, baseColorFactor: [1, 1, 1, 1], alphaTest: false, alphaRef: 0, translucent: false, doubleSided: false, usesPaint: true, decal: false },
      glass: { name: 'glass', maps: { opacity: '/vehicles/fixture/glass_o.png' }, baseColorFactor: [0.5, 0.6, 0.7, 0.4], alphaTest: false, alphaRef: 0, translucent: true, doubleSided: true, usesPaint: false, decal: true },
      unknown_mat: null,
    },
  },
  { type: 'meshes/done', diagnostics: [], millis: 1 },
];

describe.skipIf(!findBrowser())('webview (fixture vehicle in a real browser)', () => {
  let h: WebviewHarness;
  beforeAll(async () => {
    h = await WebviewHarness.open();
    // answer texture requests like the host does: an uncompressed 4x4 texture, or an error
    h.handle((m) => {
      if (m.type !== 'texture/request') return;
      if (m.vpath.endsWith('.dds')) {
        const mips = [new Uint8Array(4 * 4 * 4).fill(200), new Uint8Array(2 * 2 * 4).fill(150), new Uint8Array(4).fill(100)];
        void h.send({ type: 'texture/data', texture: { vpath: m.vpath, kind: 'compressed', format: 'rgba8', srgb: true, width: 4, height: 4, mips, completeChain: true } });
      } else {
        void h.send({ type: 'texture/data', texture: { vpath: m.vpath, kind: 'error', message: 'not in fixture' } });
      }
    });
  }, 60_000);
  afterAll(async () => h?.close());

  it('loads every message type without errors', async () => {
    for (const m of MESSAGES) await h.send(m);
    await h.waitFor('s.meshStatus !== ""');
    await h.page.waitForTimeout(300); // let textures arrive and a few frames render
    const s = await h.state();
    const file = await h.screenshot('fixture.png');
    expect(h.problems(), `webview problems (screenshot: ${file})`).toEqual([]);
    expect(s.loaded).toBe(true);
    expect(s.visibleNodes).toBe(4);
    expect(s.counts).toEqual({ flexbodies: 2, props: 2, lights: 1 });
    expect(s.treeRows).toBe(2);
  });

  it('toolbar toggles, part visibility, tabs and picking do not throw', async () => {
    for (const id of ['showBeams', 'showHidden', 'colorByPart', 'showProps', 'showLights', 'showMeshes', 'showNodes']) {
      await h.page.click(`#${id}`);
      await h.page.click(`#${id}`);
    }
    await h.page.click('#tabbody .row input[type=checkbox] >> nth=1'); // hide the wheel slot
    await h.page.click('#tabbody .row .part >> nth=0'); // select + reveal
    await h.page.click('#tabs button[data-tab="problems"]');
    await h.page.click('#tabs button[data-tab="parts"]');
    const box = (await h.page.locator('#view').boundingBox())!;
    for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.6], [0.7, 0.4]] as const) {
      await h.page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
      await h.page.mouse.down();
      await h.page.mouse.up();
    }
    await h.page.mouse.move(box.x + 50, box.y + 50);
    await h.page.mouse.down();
    await h.page.mouse.move(box.x + 250, box.y + 120, { steps: 5 }); // orbit
    await h.page.mouse.up();
    await h.page.mouse.wheel(0, -400); // zoom
    await h.page.waitForTimeout(200);
    expect(h.problems()).toEqual([]);
    expect(h.fromWebview.some((m) => m.type === 'reveal')).toBe(true);
  });
});
