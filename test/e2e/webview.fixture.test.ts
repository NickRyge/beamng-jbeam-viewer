// Always-on webview test with a tiny synthetic vehicle (no game needed): exercises every message
// type and UI path so a crash in the webview fails `npm test`.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, type AgentRequest, type EditFocusMsg, type HostToWebview, type MeshDataMsg, type WebviewToHost } from '../../src/protocol/messages';
import type { SkinDoc } from '../../src/skin/project';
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
    uvs2: Float32Array.from({ length: 16 }, (_, i) => (i % 3 ? 0.25 : 0.75)),
    indices: Uint32Array.from(idx),
    groups: [{ start: 0, count: idx.length, material }],
    origin,
    nodeMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, origin[0], origin[1], origin[2], 1],
  };
}

/** A real font file for the text-layer case (any TrueType font the machine has), else the stand-in path is tested. */
const TEST_FONT = (() => {
  const f = [path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', 'arialbd.ttf'), '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf'].find((x) => fs.existsSync(x));
  return f ? new Uint8Array(fs.readFileSync(f)) : undefined;
})();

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
        // a-b-d of the car (normal), b-c-d of the wheel (NONCOLLIDABLE)
        triA: [0, 1],
        triB: [1, 2],
        triC: [3, 3],
        triPart: [0, 1],
        triSrc: [0, -1],
        triKind: [0, 1],
      },
      flexbodies: [
        { mesh: 'body', meshKey: 'f.cdae#body', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], partPath: '/car', materialOverride: [], shownInGame: true },
        { mesh: 'ghost', meshKey: 'f.cdae#body', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1], partPath: '/car', materialOverride: [['paint', 'glass']], shownInGame: false },
        { mesh: 'lit', meshKey: 'f.cdae#body', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1], partPath: '/car', materialOverride: [['paint', 'lightsmat']], shownInGame: true },
        { mesh: 'zg', meshKey: 'f.cdae#body', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1], partPath: '/car', materialOverride: [['paint', 'zglass']], shownInGame: true },
        { mesh: 'skinned', meshKey: 'f.cdae#body', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1], partPath: '/car', materialOverride: [['paint', 'livery']], shownInGame: true },
        { mesh: 'missing', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], partPath: '/car', materialOverride: [], shownInGame: true },
      ],
      props: [
        { func: 'steering', mesh: 'steer', meshKey: 'f.cdae#steer', targetPos: [0.5, 0.5, 0.5], partPath: '/car_wheel/wheel', materialOverride: [] },
        { func: 'steering', mesh: 'steer', meshKey: 'f.cdae#steer', partPath: '/car', materialOverride: [] },
        // relocated + re-oriented (baseTranslation + baseRotation)
        { func: 'spot', mesh: 'steer', meshKey: 'f.cdae#steer', targetPos: [0, 0, 1], targetRot: [1, 0, 0, 0, 0, 1, 0, -1, 0], partPath: '/car', materialOverride: [] },
        { func: 'lowbeam', mesh: 'SPOTLIGHT', targetPos: [0, -1, 0.5], light: { kind: 'spot', innerAngle: 40, outerAngle: 45, range: 10, color: [1, 1, 0.8], dir: [0, -1, 0] }, partPath: '/car', materialOverride: [] },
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
      paint: {
        name: 'paint',
        maps: {
          baseColor: '/vehicles/fixture/paint.dds',
          normal: '/vehicles/fixture/paint_nm.dds',
          roughness: '/vehicles/fixture/paint_r.dds',
          metallic: '/vehicles/fixture/paint_m.dds',
          ao: '/vehicles/fixture/paint_ao.dds',
          emissive: '/vehicles/fixture/paint_e.dds',
        },
        uv: { emissive: 1 },
        roughnessFactor: 0.5,
        metallicFactor: 1,
        src: { vpath: '/vehicles/fixture/main.materials.json', line: 2, col: 2 }, baseColorFactor: [1, 1, 1, 1], alphaTest: false, alphaRef: 0, translucent: false, zWrite: false, doubleSided: false, usesPaint: true, decal: false },
      glass: { name: 'glass', uv: {}, maps: { opacity: '/vehicles/fixture/glass_o.png' }, baseColorFactor: [0.5, 0.6, 0.7, 0.4], alphaTest: false, alphaRef: 0, translucent: true, zWrite: false, doubleSided: true, usesPaint: false, decal: true },
      // BeamNG "translucent" + blendOp None (e.g. the etk800 body): the host reports translucent=false; alpha<1 must NOT make it transparent
      lightsmat: { name: 'lightsmat', uv: {}, maps: {}, baseColorFactor: [1, 1, 1, 0.5], alphaTest: false, alphaRef: 0, translucent: false, zWrite: false, doubleSided: false, usesPaint: false, decal: false },
      zglass: { name: 'zglass', uv: {}, maps: {}, baseColorFactor: [0.5, 0.6, 0.7, 0.4], alphaTest: false, alphaRef: 0, translucent: true, zWrite: true, doubleSided: false, usesPaint: false, decal: false },
      // layered skin material: stage 1 (livery) on the second UV set, masked by an opacity map
      livery: {
        name: 'car.skin.politi',
        uv: {},
        maps: { baseColor: '/vehicles/fixture/paint.dds' },
        baseColorFactor: [1, 1, 1, 1],
        layer2: {
          maps: { baseColor: '/vehicles/fixture/livery.dds', opacity: '/vehicles/fixture/mask.dds', roughness: '/vehicles/fixture/livery_r.dds' },
          uv: { baseColor: 1 },
          baseColorFactor: [1, 1, 1, 1],
          roughnessFactor: 0.7,
        },
        alphaTest: false,
        alphaRef: 0,
        translucent: false,
        zWrite: false,
        doubleSided: false,
        usesPaint: false,
        decal: false,
      },
      unknown_mat: null,
    },
  },
  { type: 'meshes/done', diagnostics: [], millis: 1 },
];

describe.skipIf(!findBrowser())('webview (fixture vehicle in a real browser)', () => {
  let h: WebviewHarness;
  /** texture replies in flight; awaited instead of sleeping */
  const replies: Promise<void>[] = [];
  beforeAll(async () => {
    h = await WebviewHarness.open();
    // answer texture requests like the host does: an uncompressed 4x4 texture, or an error
    h.handle((m) => {
      // the fonts of "this computer": one face, from a real font file when the test machine has it
      if (m.type === 'skin/fonts') replies.push(h.send({ type: 'skin/fonts', faces: [{ id: 0, family: 'TestFace', style: 'Bold', weight: 700, width: 100, italic: false }] }));
      if (m.type === 'skin/fontData') replies.push(h.send(TEST_FONT ? { type: 'skin/fontData', id: m.id, bytes: TEST_FONT } : { type: 'skin/fontData', id: m.id, error: 'no font file on this machine' }));
      if (m.type !== 'texture/request') return;
      if (m.vpath.endsWith('.dds')) {
        // alpha 0 on an opaque material: BeamNG often packs non-opacity data in base-colour alpha.
        // This used to make meshes see-through; the alpha check below guards it.
        const rgba0 = (n: number) => Uint8Array.from({ length: n * 4 }, (_, i) => (i % 4 === 3 ? 0 : 200));
        const mips = [rgba0(16), rgba0(4), rgba0(1)];
        replies.push(h.send({ type: 'texture/data', texture: { vpath: m.vpath, kind: 'compressed', format: 'rgba8', srgb: true, width: 4, height: 4, mips, completeChain: true } }));
      } else {
        replies.push(h.send({ type: 'texture/data', texture: { vpath: m.vpath, kind: 'error', message: 'not in fixture' } }));
      }
    });
  }, 60_000);
  afterAll(async () => h?.close());

  it('loads every message type without errors', async () => {
    for (const m of MESSAGES) await h.send(m);
    await h.waitFor('s.meshStatus !== ""');
    // deterministic: every texture request answered, then two rendered frames
    await h.page.waitForFunction(() => true);
    for (let i = 0; i < 50 && h.fromWebview.filter((m) => m.type === 'texture/request').length > replies.length; i++) await h.page.waitForTimeout(50);
    await Promise.all(replies);
    await h.nextFrames(2);
    const s = await h.state();
    const file = await h.screenshot('fixture.png');
    expect(h.problems(), `webview problems (screenshot: ${file})`).toEqual([]);
    expect(s.loaded).toBe(true);
    expect(s.visibleNodes).toBe(4);
    expect(s.counts).toEqual({ flexbodies: 5, props: 3, lights: 1 });
    // only blending materials are transparent; opaque ones always write depth (else meshes 'vanish' at some angles)
    expect(s.materials.paint).toEqual({ transparent: false, depthWrite: true });
    expect(s.materials.lightsmat).toEqual({ transparent: false, depthWrite: true });
    expect(s.materials.glass).toEqual({ transparent: true, depthWrite: false });
    expect(s.materials.zglass).toEqual({ transparent: true, depthWrite: true });
    expect(s.treeRows).toBe(2);
    // every pixel of the framebuffer must stay opaque, or the page shows through ("see-through" meshes)
    const alphas = await h.page.evaluate(() => (window as unknown as { __beamngViewer: { alphaGrid(n: number): number[] } }).__beamngViewer.alphaGrid(40));
    expect(alphas.filter((a) => a !== 255).length, 'pixels with alpha < 255').toBe(0);
  }, 60_000);

  it('toolbar toggles, part visibility, tabs and picking do not throw', async () => {
    for (const id of ['showBeams', 'showHidden', 'colorByPart', 'showProps', 'showLights', 'showCones', 'showMeshes', 'showNodes']) {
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
  }, 60_000);
  it('PBR layer views: maps load lazily per layer, render without errors, layer views never blend', async () => {
    const requested = () => new Set(h.fromWebview.filter((m) => m.type === 'texture/request').map((m) => (m as { vpath: string }).vpath));
    const settle = async () => {
      for (let i = 0; i < 50 && h.fromWebview.filter((m) => m.type === 'texture/request').length > replies.length; i++) await h.page.waitForTimeout(50);
      await Promise.all(replies);
      await h.nextFrames(2);
    };
    // layered material: the full view already needs the stage-1 livery + its mask; its roughness only in the roughness view
    expect(requested().has('/vehicles/fixture/livery.dds')).toBe(true);
    expect(requested().has('/vehicles/fixture/mask.dds')).toBe(true);
    expect(requested().has('/vehicles/fixture/livery_r.dds')).toBe(false);
    // the full view only needs base colour (+ opacity)
    expect(requested().has('/vehicles/fixture/paint_nm.dds')).toBe(false);
    const expectMap: Record<string, string> = { normal: 'paint_nm', roughness: 'paint_r', metallic: 'paint_m', ao: 'paint_ao', emissive: 'paint_e' };
    for (const layer of ['baseColor', 'normal', 'roughness', 'metallic', 'ao', 'opacity', 'emissive', 'uv', 'lit', 'full']) {
      await h.page.evaluate((l) => (window as unknown as { __beamngViewer: { setLayer(x: string): void } }).__beamngViewer.setLayer(l), layer);
      await settle();
      const s = await h.state();
      expect(s.layer).toBe(layer);
      if (expectMap[layer]) expect(requested().has(`/vehicles/fixture/${expectMap[layer]}.dds`), `${layer} map requested`).toBe(true);
      if (layer === 'roughness') expect(requested().has('/vehicles/fixture/livery_r.dds'), 'stage-1 roughness requested').toBe(true);
      if (layer !== 'full' && layer !== 'lit') expect(s.materials.glass, `${layer}: no blending in layer views`).toEqual({ transparent: false, depthWrite: true });
      if (layer === 'lit') {
        expect(s.materials.glass, 'lit: glass blends like the full view').toEqual({ transparent: true, depthWrite: false });
        // the lit view needs roughness + metallic maps (stage 0 and the livery's), requested on demand
        expect(requested().has('/vehicles/fixture/livery_r.dds')).toBe(true);
        const alphas = await h.page.evaluate(() => (window as unknown as { __beamngViewer: { alphaGrid(n: number): number[] } }).__beamngViewer.alphaGrid(30));
        expect(alphas.filter((a) => a !== 255).length, 'lit: framebuffer stays opaque').toBe(0);
      }
      await h.screenshot(`fixture-layer-${layer}.png`);
    }
    // back to full: blending restored
    expect((await h.state()).materials.glass).toEqual({ transparent: true, depthWrite: false });
    expect(h.problems()).toEqual([]);
  }, 60_000);
  it('live reload keeps camera, hidden slots and selection; a fresh load resets them', async () => {
    const api = () => h.page.evaluate(() => (window as unknown as { __beamngViewer: { state(): unknown } }).__beamngViewer.state()) as Promise<Record<string, unknown>>;
    await h.page.evaluate(() => (window as unknown as { __beamngViewer: { focus(a: unknown, b: unknown, c: unknown): void } }).__beamngViewer.focus([0, 0, 0], [1, 1, 1], 3));
    // ensure the wheel slot is hidden (an earlier test may already have toggled it)
    const wheelBox = h.page.locator('#tabbody .row input[type=checkbox]').nth(1);
    if (await wheelBox.isChecked()) await wheelBox.click();
    await h.page.click('#tabbody .row .part >> nth=0'); // select the root part
    const before = await api();
    expect(before.hidden).toEqual(['/car_wheel/']);
    const loaded = MESSAGES.find((m) => m.type === 'vehicle/loaded')!;
    await h.send({ ...loaded, reload: { changed: ['car.jbeam'] } } as typeof loaded);
    await h.nextFrames(2);
    const after = await api();
    // unchanged up to orbit-damping drift (a re-fit would move the camera by metres)
    const [a, b] = [after.camera as number[], before.camera as number[]];
    expect(Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)).toBeLessThan(0.05);
    expect(after.hidden).toEqual(['/car_wheel/']);
    expect(after.selectedPart).toBe(before.selectedPart);
    expect(String(after.reloadNote)).toContain('car.jbeam');
    // a non-reload load (new vehicle) resets the view state
    await h.send(loaded);
    await h.nextFrames(2);
    const fresh = await api();
    expect(fresh.hidden).toEqual([]);
    expect(fresh.selectedPart).toBeUndefined();
    expect(h.problems()).toEqual([]);
  }, 60_000);
  it('paint picker recolours only paint-taking materials; reset returns to the .pc paint', async () => {
    // replay the vehicle (the previous test ended with a bare reload)
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    const colors = async () => ((await h.state()) as unknown as { materialColors: Record<string, number[]> }).materialColors;
    const close = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-3);
    const before = await colors();
    expect(close(before.paint!, [0.8, 0.1, 0.1, 1])).toBe(true); // fixture .pc paint
    await h.page.locator('#paintColor').evaluate((el: HTMLInputElement) => {
      el.value = '#00ff00';
      el.dispatchEvent(new Event('input'));
    });
    const after = await colors();
    expect(close(after.paint!, [0, 1, 0, 1])).toBe(true);
    expect(after.glass).toEqual(before.glass); // not a paint material
    await h.page.click('#paintReset');
    expect(close((await colors()).paint!, [0.8, 0.1, 0.1, 1])).toBe(true);
    expect(h.problems()).toEqual([]);
  }, 60_000);
  it('Problems tab: severity and "only my mod" filters, grouped by file', async () => {
    const loaded = MESSAGES.find((m) => m.type === 'vehicle/loaded')! as Extract<HostToWebview, { type: 'vehicle/loaded' }>;
    const diagnostics = [
      { severity: 'warning' as const, message: 'mod warning', origin: 'mod' as const, src: { vpath: '/vehicles/fixture/car.jbeam', line: 2, col: 0 } },
      { severity: 'error' as const, message: 'mod error', origin: 'mod' as const, src: { vpath: '/vehicles/fixture/car.jbeam', line: 5, col: 0 } },
      { severity: 'error' as const, message: 'game error', origin: 'game' as const, src: { vpath: '/vehicles/common/x.jbeam', line: 0, col: 0 } },
    ];
    await h.send({ ...loaded, data: { ...loaded.data, diagnostics } });
    await h.page.click('#tabs button[data-tab="problems"]');
    const rows = () => h.page.locator('#tabbody .diag').allTextContents();
    expect(await h.page.locator('#tabbody .diag-file').count()).toBe(2);
    expect((await rows()).length).toBe(3);
    await h.page.locator('input[data-filter="onlyMod"]').check();
    expect((await rows()).map((t) => t.includes('game error'))).toEqual([false, false]);
    await h.page.locator('input[data-filter="errors"]').uncheck();
    const left = await rows();
    expect(left.length).toBe(1);
    expect(left[0]).toContain('mod warning');
    await h.page.locator('input[data-filter="warnings"]').uncheck();
    expect(await h.page.locator('#tabbody').textContent()).toContain('No problems match');
    // restore filters and tab for later tests
    for (const f of ['errors', 'warnings']) await h.page.locator(`input[data-filter="${f}"]`).check();
    await h.page.locator('input[data-filter="onlyMod"]').uncheck();
    await h.page.click('#tabs button[data-tab="parts"]');
    expect(h.problems()).toEqual([]);
  }, 60_000);
  it('edit mode: focus tiers, attachments, cursor rows, controls; framebuffer stays opaque', async () => {
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    type Edit = { mode: boolean; pinned: boolean; part?: string; note: string; hud: string; wire: Record<string, number>; meshTiers: Record<string, number> };
    const edit = async () => ((await h.state()) as unknown as { edit: Edit }).edit;
    // a part selected in the render view carries over into JBeam mode
    await h.page.click('#tabbody .row .part >> nth=0');
    await h.page.click('#modeSwitch [data-mode="jbeam"]');
    expect(h.fromWebview.some((m) => m.type === 'edit/mode' && m.on && m.partPath === '/car')).toBe(true);
    expect(await h.page.evaluate(() => document.body.classList.contains('editing'))).toBe(true);
    expect((await edit()).hud).toContain('Put the text cursor');
    // nothing focused yet: the part overview lists the parts; clicking one asks the host to focus it
    expect(((await edit()) as unknown as { overviewRows: number }).overviewRows).toBe(2);
    await h.page.locator('#partFilter').fill('whe');
    expect(((await edit()) as unknown as { overviewRows: number }).overviewRows).toBe(1);
    await h.page.click('#partList .prow');
    expect(h.fromWebview.some((m) => m.type === 'edit/focusPart' && m.partPath === '/car_wheel/wheel')).toBe(true);
    await h.page.locator('#partFilter').fill('');
    // the host focuses part /car: node a is on the cursor line, flexbody "lit" too; node c (wheel) is attached by beam b-c
    await h.send({ type: 'edit/focus', pinned: false, focus: carFocus() });
    await h.nextFrames(1);
    expect(((await edit()) as unknown as { overviewRows: number }).overviewRows).toBe(0);
    await h.nextFrames(2);
    let e = await edit();
    expect(e.part).toBe('car');
    // cursor beam b-c lights up both its ends
    // node d is only bound through a flexbody group: drawn quietly, not listed as an attachment
    expect(e.wire).toMatchObject({ focusNodes: 2, focusBeams: 2, attachments: 1, boundNodes: 1, cursorNodes: 3, cursorBeams: 1, contextNodes: 0 });
    expect(e.wire.labels).toBeGreaterThan(0);
    // 9 mesh objects: flexbody 2 is on the cursor line; the wheel's prop and 3 other flexbodies are context
    expect(e.meshTiers).toEqual({ cursor: 1, focus: 4, context: 4 });
    expect(e.hud).toContain('Attached to (1 nodes, by beams/props)');
    expect(e.hud).toContain('bound to 1 nodes of other parts (groups: wheelgroup)');
    expect(e.hud).toContain('wheel: c');
    expect(e.hud).toContain('Cursor: node a · beam b–c · flexbody lit');
    let alphas = await h.page.evaluate(() => (window as unknown as { __beamngViewer: { alphaGrid(n: number): number[] } }).__beamngViewer.alphaGrid(40));
    expect(alphas.filter((a) => a !== 255).length, 'edit mode: pixels with alpha < 255').toBe(0);
    await h.screenshot('fixture-edit.png');

    // controls
    for (const [id, v] of [['focusOpacity', '100'], ['focusOpacity', '30'], ['ctxOpacity', '0'], ['ctxOpacity', '40']] as const) {
      await h.page.locator(`#${id}`).evaluate((el: HTMLInputElement, val) => {
        el.value = val;
        el.dispatchEvent(new Event('input'));
      }, v);
    }
    await h.page.click('#ctxWire');
    expect((await edit()).wire.contextNodes).toBe(0); // d is drawn as mesh-bound
    await h.page.click('#ctxWire');
    await h.page.click('#showLabels');
    await h.nextFrames(1);
    expect((await edit()).wire.labels).toBe(0);
    await h.page.click('#showLabels');
    await h.page.click('#pin');
    expect(h.fromWebview.some((m) => m.type === 'edit/pin' && m.pinned)).toBe(true);
    await h.page.click('#frame');
    await h.page.keyboard.press('f');
    const box = (await h.page.locator('#view').boundingBox())!;
    for (const [fx, fy] of [[0.5, 0.5], [0.4, 0.6]] as const) {
      await h.page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
      await h.page.mouse.down();
      await h.page.mouse.up();
    }
    alphas = await h.page.evaluate(() => (window as unknown as { __beamngViewer: { alphaGrid(n: number): number[] } }).__beamngViewer.alphaGrid(40));
    expect(alphas.filter((a) => a !== 255).length, 'see-through focus: pixels with alpha < 255').toBe(0);

    // nothing focused: the note is shown
    await h.send({ type: 'edit/focus', pinned: true, focus: null, note: '"x" is not used by this config.' });
    e = await edit();
    expect(e.hud).toContain('not used by this config');
    expect(e.hud).toContain('pinned');
    expect(e.meshTiers.context).toBe(9);

    // a reload drops the stale focus until the host sends a new one
    await h.send({ ...MESSAGES.find((m) => m.type === 'vehicle/loaded')!, reload: { changed: ['car.jbeam'] } } as HostToWebview);
    expect((await edit()).mode).toBe(true);

    await h.page.click('#modeSwitch [data-mode="render"]');
    e = await edit();
    expect(e.mode).toBe(false);
    expect(e.meshTiers).toEqual({ cursor: 0, focus: 0, context: 0 });
    expect(h.fromWebview.some((m) => m.type === 'edit/mode' && !m.on)).toBe(true);
    expect(await h.page.evaluate(() => document.body.classList.contains('editing'))).toBe(false);
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('edit mode clicks: own node selects quietly, foreign node shows a card, beam shows details', async () => {
    for (const m of MESSAGES) await h.send(m);
    type V = { __beamngViewer: { setEditMode(on: boolean): void; nodeScreen(i: number): [number, number]; focus(a: unknown, b: unknown, c: unknown): void } };
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setEditMode(true));
    await h.send({ type: 'edit/focus', pinned: false, focus: carFocus() });
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([0.3, 0.3, 0.3], [0.4, -1, 0.7], 3.5));
    await h.nextFrames(2);
    const at = (i: number) => h.page.evaluate((n) => (window as unknown as V).__beamngViewer.nodeScreen(n), i);
    const edit = async () =>
      ((await h.state()) as unknown as { edit: { sel: Record<string, number>; card: string; hud: string } }).edit;
    const reveals = () => h.fromWebview.filter((m) => m.type === 'reveal') as Array<{ preserveFocus?: boolean }>;

    // own node a: selected, its row shown without stealing focus
    const before = reveals().length;
    let [x, y] = await at(0);
    await h.page.mouse.click(x, y);
    expect((await edit()).sel).toEqual({ nodes: [0] });
    expect(reveals().length).toBe(before + 1);
    expect(reveals().at(-1)!.preserveFocus).toBe(true);
    expect((await edit()).hud).toContain('Selected: node a');

    // node c belongs to the wheel: a card explains it, nothing is opened
    [x, y] = await at(2);
    await h.page.mouse.click(x, y);
    let e = await edit();
    expect(e.sel).toEqual({ hotNode: 2 });
    expect(e.card).toContain('c is defined in another part');
    expect(e.card).toContain('part wheel');
    expect(e.card).toContain('your beams: b–c');
    expect(reveals().length).toBe(before + 1);
    await h.screenshot('fixture-edit-foreign-node.png');
    await h.page.click('#card button:has-text("Edit wheel")');
    expect(h.fromWebview.some((m) => m.type === 'edit/focusPart' && m.partPath === '/car_wheel/wheel')).toBe(true);
    await h.page.keyboard.press('Escape');
    expect((await edit()).card).toBe('');

    // beam a-b: details card, filled by the host's answer
    const [ax, ay] = await at(0);
    const [bx, by] = await at(1);
    await h.page.mouse.click((ax + bx) / 2, (ay + by) / 2);
    e = await edit();
    expect(e.sel).toEqual({ beam: 0 });
    expect(e.card).toContain('beam a – b');
    expect(h.fromWebview.some((m) => m.type === 'inspect/beam' && m.index === 0)).toBe(true);
    await h.send({
      type: 'inspect/beam',
      index: 0,
      details: { id1: 'a', id2: 'b', partName: 'car', length: 1, props: [['beamSpring', 4000000], ['beamType', '|NORMAL'], ['nodeWeight', 2]] },
    });
    await h.nextFrames(1);
    e = await edit();
    expect(e.card).toContain('beamSpring4000000');
    expect(e.card).toContain('length 1.000 m');
    await h.screenshot('fixture-edit-beam.png');

    // mouse back/forward walk the click history: beam <- (Esc) <- node c card <- node a
    const mouseNav = (button: 3 | 4) => h.page.evaluate((b) => window.dispatchEvent(new MouseEvent('mouseup', { button: b })), button);
    await mouseNav(3);
    expect((await edit()).sel).toEqual({});
    await mouseNav(3);
    e = await edit();
    expect(e.sel).toEqual({ hotNode: 2 });
    expect(e.card).toContain('c is defined in another part');
    await mouseNav(3);
    expect((await edit()).sel).toEqual({ nodes: [0] });
    await mouseNav(4);
    expect((await edit()).sel).toEqual({ hotNode: 2 });
    // leaving the part is a step too: back asks the host to refocus /car, then restores the selection there
    await h.send({ type: 'edit/focus', pinned: false, focus: { ...carFocus(), partName: 'wheel', partPaths: ['/car_wheel/wheel'], rows: { nodes: [2, 3], beams: [2], triangles: [1], flexbodies: [], props: [0] } } });
    await h.nextFrames(1);
    expect((await edit()).sel).toEqual({});
    const asked = h.fromWebview.filter((m) => m.type === 'edit/focusPart' && m.partPath === '/car').length;
    await h.page.keyboard.press('Alt+ArrowLeft');
    expect(h.fromWebview.filter((m) => m.type === 'edit/focusPart' && m.partPath === '/car').length).toBe(asked + 1);
    await h.send({ type: 'edit/focus', pinned: false, focus: carFocus() });
    await h.nextFrames(1);
    expect((await edit()).sel).toEqual({ hotNode: 2 });

    // nothing focused: clicking the ghost car focuses the clicked part
    await h.send({ type: 'edit/focus', pinned: false, focus: null, note: 'The cursor is not inside a part.' });
    await h.nextFrames(1);
    [x, y] = await at(0);
    const n = h.fromWebview.filter((m) => m.type === 'edit/focusPart').length;
    await h.page.mouse.click(x, y);
    expect(h.fromWebview.filter((m) => m.type === 'edit/focusPart').length).toBe(n + 1);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setEditMode(false));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('live update (vehicle/update): wire moves, meshes and textures stay, selection follows the node id', async () => {
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    type V = { __beamngViewer: { setEditMode(on: boolean): void; nodeScreen(i: number): [number, number]; focus(a: unknown, b: unknown, c: unknown): void } };
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setEditMode(true));
    await h.send({ type: 'edit/focus', pinned: false, focus: carFocus() });
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([0.3, 0.3, 0.3], [0.4, -1, 0.7], 3.5));
    await h.nextFrames(2);
    // select node b
    const [x, y] = await h.page.evaluate(() => (window as unknown as V).__beamngViewer.nodeScreen(1));
    await h.page.mouse.click(x, y);
    type S = { edit: { sel: Record<string, number> }; counts: Record<string, number>; reloadNote: string; liveNote: string; visibleNodes: number };
    const st = async () => (await h.state()) as unknown as S;
    expect((await st()).edit.sel).toEqual({ nodes: [1] });
    const texRequests = h.fromWebview.filter((m) => m.type === 'texture/request').length;
    const meshesBefore = (await st()).counts;

    // the user typed: a new node "z" before b, and b moved
    const loaded = MESSAGES.find((m) => m.type === 'vehicle/loaded')! as Extract<HostToWebview, { type: 'vehicle/loaded' }>;
    const wf = loaded.data.wireframe!;
    const data = {
      ...loaded.data,
      wireframe: {
        ...wf,
        nodeIds: ['a', 'z', 'b', 'c', 'd'],
        nodePos: [0, 0, 0, 0.5, 0.5, 0, 1.2, 0, 0, 0, 1, 0, 0, 0, 1],
        nodePart: [0, 0, 0, 1, 1],
        nodeSrc: [0, 0, 0, 0, -1],
        beamA: [0, 2, 3],
        beamB: [2, 3, 4],
      },
    };
    await h.send({ type: 'vehicle/update', version: PROTOCOL_VERSION, data, changed: ['car.jbeam'], millis: 42 });
    await h.send({ type: 'edit/focus', pinned: false, focus: { ...carFocus(), rows: { ...carFocus().rows, nodes: [0, 1, 2] }, attachments: [{ node: 3, via: ['beam'], partPath: '/car_wheel/wheel' }] } });
    await h.nextFrames(2);
    let s = await st();
    expect(s.edit.sel).toEqual({ nodes: [2] }); // still b
    expect(s.counts).toEqual(meshesBefore);
    expect(h.fromWebview.filter((m) => m.type === 'texture/request').length).toBe(texRequests);
    expect(s.reloadNote).toContain('updated from car.jbeam in 42 ms');
    expect((await h.page.evaluate(() => (window as unknown as V).__beamngViewer.nodeScreen(2)))[0]).not.toBeCloseTo(x, 0);

    // a syntax error while typing: shown in the HUD, the last good version stays
    await h.send({ type: 'vehicle/note', text: '⚠ car.jbeam:12: Expected "]" (showing the last good version)' });
    await h.nextFrames(1);
    s = await st();
    expect(s.liveNote).toContain('last good version');
    expect(((await h.state()) as unknown as { edit: { hud: string } }).edit.hud).toContain('car.jbeam:12');
    await h.send({ type: 'vehicle/note', text: '' });
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setEditMode(false));
    // render mode takes updates too
    await h.send({ type: 'vehicle/update', version: PROTOCOL_VERSION, data: loaded.data, changed: ['car.jbeam'], millis: 3 });
    // wait for the real condition (postMessage is async); on failure say what the page had
    await h.waitFor('s.visibleNodes === 4', 5000).catch(async () => {
      const x = (await h.state()) as unknown as { visibleNodes: number; hidden: string[] };
      throw new Error(`visibleNodes ${x.visibleNodes}, hidden ${JSON.stringify(x.hidden)}`);
    });
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('gizmo: on the selected own node, previews the drag, sends the move, reverts when refused, absent on locked nodes', async () => {
    for (const m of MESSAGES) await h.send(m);
    type V = {
      __beamngViewer: {
        setEditMode(on: boolean): void;
        nodeScreen(i: number): [number, number];
        focus(a: unknown, b: unknown, c: unknown): void;
        gizmoDrag(d: [number, number, number]): void;
      };
    };
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setEditMode(true));
    await h.send({ type: 'edit/focus', pinned: false, focus: { ...carFocus(), locked: [{ node: 1, reason: 'its position uses $variables or expressions' }] } });
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([0.3, 0.3, 0.3], [0.4, -1, 0.7], 3.5));
    await h.nextFrames(2);
    type S = { edit: { sel: Record<string, unknown>; gizmo?: { movers: number[]; partners: number[] }; hud: string }; liveNote: string };
    const st = async () => (await h.state()) as unknown as S;
    const at = (i: number) => h.page.evaluate((n) => (window as unknown as V).__beamngViewer.nodeScreen(n), i);

    // select node a: the gizmo attaches to it
    let [x, y] = await at(0);
    await h.page.mouse.click(x, y);
    expect((await st()).edit.gizmo).toMatchObject({ movers: [0] });
    expect((await st()).edit.hud).toContain('Gizmo: move (W) around the selection centre');
    await h.screenshot('fixture-gizmo.png');

    // drag +10 cm in X: the wire follows at once, the host is asked to write it
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.gizmoDrag([0.1, 0, 0]));
    const moved = h.fromWebview.filter((m) => m.type === 'edit/moveNodes').at(-1) as Extract<WebviewToHost, { type: 'edit/moveNodes' }>;
    expect(moved.moves).toHaveLength(1);
    expect(moved.moves[0]!.node).toBe(0);
    expect(moved.moves[0]!.delta[0]).toBeCloseTo(0.1, 6);
    expect(moved.moves[0]!.delta[1]).toBeCloseTo(0, 6);
    expect((await at(0))[0]).not.toBeCloseTo(x, 0);
    expect((await st()).liveNote).toContain('writing a');

    // the host refuses: the node goes back, the reason is shown
    await h.send({ type: 'edit/result', ok: false, nodes: [0], message: 'a: its position uses $variables or expressions' });
    await h.nextFrames(1);
    const back = await at(0);
    expect(back[0]).toBeCloseTo(x, 0);
    expect((await st()).liveNote).toContain('not moved');

    // a locked node gets no gizmo, and the HUD says why
    [x, y] = await at(1);
    await h.page.mouse.click(x, y);
    const s = await st();
    expect(s.edit.sel).toEqual({ nodes: [1] });
    expect(s.edit.gizmo).toBeUndefined();
    expect(s.edit.hud).toContain("can't move: its position uses $variables");
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setEditMode(false));
    expect((await st()).edit.gizmo).toBeUndefined();
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('triangles: toggle in both bars, focus-only in JBeam mode, click shows the details card', async () => {
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(1);
    type V = {
      __beamngViewer: { setEditMode(on: boolean): void; worldScreen(p: [number, number, number]): [number, number]; focus(a: unknown, b: unknown, c: unknown): void };
    };
    type S = { triangles: number; edit: { sel: Record<string, number>; card: string; hud: string } };
    const st = async () => (await h.state()) as unknown as S;
    expect((await st()).triangles).toBe(0); // off by default
    await h.page.click('#showTris');
    expect((await st()).triangles).toBe(2);
    await h.screenshot('fixture-triangles.png');

    // JBeam mode: the same setting, only the focus part's triangles
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setEditMode(true));
    expect(await h.page.locator('#editTris').isChecked()).toBe(true);
    await h.send({ type: 'edit/focus', pinned: false, focus: carFocus() });
    await h.nextFrames(1);
    expect((await st()).triangles).toBe(1);
    expect((await st()).edit.hud).toContain('1 triangles');

    // meshes out of the way, then click the middle of triangle a-b-d
    for (const id of ['showMeshes', 'showProps']) {
      await h.page.locator(`#${id}`).evaluate((el: HTMLInputElement) => {
        el.checked = false;
        el.dispatchEvent(new Event('change'));
      });
    }
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([0.3, 0, 0.3], [0.3, -1, 0.4], 2.5));
    await h.nextFrames(2);
    const [x, y] = await h.page.evaluate(() => (window as unknown as V).__beamngViewer.worldScreen([0.3, 0, 0.3]));
    await h.page.mouse.click(x, y);
    const e = (await st()).edit;
    expect(e.sel).toEqual({ tri: 0 });
    expect(e.card).toContain('triangle a – b – d');
    expect(h.fromWebview.some((m) => m.type === 'inspect/triangle' && m.index === 0)).toBe(true);
    await h.send({
      type: 'inspect/triangle',
      index: 0,
      details: { ids: ['a', 'b', 'd'], partName: 'car', area: 0.5, fromQuad: false, props: [['dragCoef', 50]], defaults: [['liftCoef', 50], ['groundModel', 'asphalt']] },
    });
    await h.nextFrames(1);
    const card = (await st()).edit.card;
    expect(card).toContain('area 0.5000 m²');
    expect(card).toContain('dragCoef50');
    expect(card).toContain('asphalt (game default)');
    await h.screenshot('fixture-triangle-card.png');
    await h.page.click('#editTris');
    expect((await st()).triangles).toBe(0);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setEditMode(false));
    expect(await h.page.locator('#showTris').isChecked()).toBe(false);
    for (const id of ['showMeshes', 'showProps']) {
      await h.page.locator(`#${id}`).evaluate((el: HTMLInputElement) => {
        el.checked = true;
        el.dispatchEvent(new Event('change'));
      });
    }
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('E3: mirror partner follows mirrored, shift multi-select, rotate about the centre, All / Ctrl+A / Alt+box', async () => {
    // a small symmetric part: pl / pr mirror each other, c on the centre line, q only on the left
    const base = MESSAGES.find((m) => m.type === 'vehicle/loaded')! as Extract<HostToWebview, { type: 'vehicle/loaded' }>;
    const wireframe = {
      partPaths: ['/car'],
      srcs: [{ vpath: '/vehicles/fixture/car.jbeam', line: 3, col: 4 }],
      nodeIds: ['pl', 'pr', 'c', 'q'],
      nodePos: [0.5, 0, 0, -0.5, 0, 0, 0, 0, 1, 0.5, 1, 0],
      nodePart: [0, 0, 0, 0],
      nodeSrc: [0, 0, 0, 0],
      beamA: [0, 0],
      beamB: [1, 3],
      beamPart: [0, 0],
      beamSrc: [0, 0],
      triA: [],
      triB: [],
      triC: [],
      triPart: [],
      triSrc: [],
      triKind: [],
    };
    await h.send({ ...base, data: { ...base.data, wireframe, flexbodies: [], props: [] } });
    type V = {
      __beamngViewer: {
        setEditMode(on: boolean): void;
        nodeScreen(i: number): [number, number];
        nodePos(i: number): number[];
        focus(a: unknown, b: unknown, c: unknown): void;
        gizmoDrag(d: [number, number, number], rotZ?: number, scale?: number): void;
      };
    };
    const api = <T>(fn: (v: V['__beamngViewer']) => T) => h.page.evaluate(`(${fn.toString()})(window.__beamngViewer)`) as Promise<T>;
    await api((v) => v.setEditMode(true));
    const rows = { nodes: [0, 1, 2, 3], beams: [0, 1], triangles: [], flexbodies: [], props: [] };
    const empty = { nodes: [], beams: [], triangles: [], flexbodies: [], props: [] };
    await h.send({ type: 'edit/focus', pinned: false, focus: { partName: 'car', partPaths: ['/car'], rows, cursor: empty, attachments: [], attachBeams: [], meshGroups: [], locked: [] } });
    await api((v) => v.focus([0, 0.5, 0.3], [0.2, -1, 0.8], 4));
    await h.nextFrames(2);
    type S = { edit: { sel: { nodes?: number[] }; gizmo?: { movers: number[]; partners: number[]; mode: string }; hud: string } };
    const st = async () => ((await h.state()) as unknown as S).edit;
    const click = async (i: number, shift = false) => {
      const [x, y] = await h.page.evaluate((n) => (window as unknown as V).__beamngViewer.nodeScreen(n), i);
      if (shift) await h.page.keyboard.down('Shift');
      await h.page.mouse.click(x, y);
      if (shift) await h.page.keyboard.up('Shift');
    };
    const lastMoves = () => (h.fromWebview.filter((m) => m.type === 'edit/moveNodes').at(-1) as Extract<WebviewToHost, { type: 'edit/moveNodes' }>).moves;

    // pl selected: pr is its mirror partner and moves mirrored
    await click(0);
    expect((await st()).gizmo).toMatchObject({ movers: [0], partners: [1] });
    expect((await st()).hud).toContain('Mirror X: pr follow mirrored');
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.gizmoDrag([0.1, 0.2, 0]));
    let moves = lastMoves();
    expect(moves.map((m) => m.node)).toEqual([0, 1]);
    expect(moves[0]!.delta.map((d) => +d.toFixed(6))).toEqual([0.1, 0.2, 0]);
    expect(moves[1]!.delta.map((d) => +d.toFixed(6))).toEqual([-0.1, 0.2, 0]);
    await h.send({ type: 'edit/result', ok: false, nodes: [0, 1], message: 'test' }); // put them back
    await h.nextFrames(1);
    expect(await h.page.evaluate(() => (window as unknown as V).__beamngViewer.nodePos(1))).toEqual([-0.5, 0, 0]);

    // without mirror; shift adds q; rotate 90 deg about Z around the centre keeps their distance
    await h.page.click('#mirrorX');
    await click(3, true);
    expect((await st()).sel.nodes).toEqual([0, 3]);
    expect((await st()).gizmo).toMatchObject({ movers: [0, 3], partners: [] });
    await h.page.click('#gmRotate');
    expect((await st()).gizmo!.mode).toBe('rotate');
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.gizmoDrag([0, 0, 0], 90));
    moves = lastMoves();
    expect(moves.map((m) => m.node)).toEqual([0, 3]);
    // pl (0.5,0,0) and q (0.5,1,0) about their centre (0.5,0.5,0): pl -> (1,0.5,0), q -> (0,0.5,0)
    expect(moves[0]!.delta.map((d) => +d.toFixed(6))).toEqual([0.5, 0.5, 0]);
    expect(moves[1]!.delta.map((d) => +d.toFixed(6))).toEqual([-0.5, -0.5, 0]);
    await h.send({ type: 'edit/result', ok: false, nodes: [0, 3], message: 'test' });
    await h.page.click('#gmMove');
    await h.page.click('#mirrorX');

    // All, Ctrl+A, Alt+box
    await h.page.click('#selAll');
    expect((await st()).sel.nodes).toEqual([0, 1, 2, 3]);
    await h.page.keyboard.press('Escape');
    expect((await st()).sel.nodes).toBeUndefined();
    await h.page.mouse.move(5, 300);
    await h.page.keyboard.press('Control+a');
    expect((await st()).sel.nodes).toEqual([0, 1, 2, 3]);
    await h.page.keyboard.press('Escape');
    const box = (await h.page.locator('#view').boundingBox())!;
    await h.page.keyboard.down('Alt');
    await h.page.mouse.move(box.x + 5, box.y + 60);
    await h.page.mouse.down();
    await h.page.mouse.move(box.x + box.width - 5, box.y + box.height - 5, { steps: 4 });
    await h.page.mouse.up();
    await h.page.keyboard.up('Alt');
    expect((await st()).sel.nodes?.sort()).toEqual([0, 1, 2, 3]);
    // every partner is itself selected, so nobody moves twice
    expect((await st()).gizmo).toMatchObject({ partners: [] });
    await h.screenshot('fixture-e3-group.png');
    await api((v) => v.setEditMode(false));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('E3: selection axes, 3D cursor pivot (Ctrl+click), mirror partner in the twin part (door_L -> door_R)', async () => {
    const base = MESSAGES.find((m) => m.type === 'vehicle/loaded')! as Extract<HostToWebview, { type: 'vehicle/loaded' }>;
    // door_L: a1l (0.5,0,0), a2l (0.5,1,0); door_R: a1r, a2r mirrored; c on the centre line in the body
    const wireframe = {
      partPaths: ['/body/door_L', '/body/door_R', '/body'],
      srcs: [{ vpath: '/vehicles/fixture/car.jbeam', line: 3, col: 4 }],
      nodeIds: ['a1l', 'a2l', 'a1r', 'a2r', 'c'],
      nodePos: [0.5, 0, 0, 0.5, 1, 0, -0.5, 0, 0, -0.5, 1, 0, 0, 0.5, 1],
      nodePart: [0, 0, 1, 1, 2],
      nodeSrc: [0, 0, 0, 0, 0],
      beamA: [0, 2],
      beamB: [1, 3],
      beamPart: [0, 1],
      beamSrc: [0, 0],
      triA: [],
      triB: [],
      triC: [],
      triPart: [],
      triSrc: [],
      triKind: [],
    };
    await h.send({ ...base, data: { ...base.data, wireframe, flexbodies: [], props: [] } });
    type V = {
      __beamngViewer: {
        setEditMode(on: boolean): void;
        nodeScreen(i: number): [number, number];
        focus(a: unknown, b: unknown, c: unknown): void;
        gizmoDrag(d: [number, number, number], rotZ?: number, scale?: number): void;
      };
    };
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setEditMode(true));
    const empty = { nodes: [], beams: [], triangles: [], flexbodies: [], props: [] };
    const rows = { nodes: [0, 1], beams: [0], triangles: [], flexbodies: [], props: [] };
    await h.send({ type: 'edit/focus', pinned: false, focus: { partName: 'door_L', partPaths: ['/body/door_L'], rows, cursor: empty, attachments: [], attachBeams: [], meshGroups: [], locked: [] } });
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([0, 0.5, 0.3], [0.2, -1, 0.8], 4));
    await h.nextFrames(2);
    type S = { edit: { sel: { nodes?: number[] }; gizmo?: { movers: number[]; partners: number[]; pivot: number[]; quat: number[] }; hud: string; cursor3d?: number[] } };
    const st = async () => ((await h.state()) as unknown as S).edit;
    const screen = (i: number) => h.page.evaluate((n) => (window as unknown as V).__beamngViewer.nodeScreen(n), i);

    // a1l in door_L: its partner a1r lives in door_R and moves mirrored with it
    let [x, y] = await screen(0);
    await h.page.mouse.click(x, y);
    expect((await st()).gizmo).toMatchObject({ movers: [0], partners: [2] });
    expect((await st()).hud).toContain('(1 in door_R)');
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.gizmoDrag([0.1, 0, 0.2]));
    const moves = (h.fromWebview.filter((m) => m.type === 'edit/moveNodes').at(-1) as Extract<WebviewToHost, { type: 'edit/moveNodes' }>).moves;
    expect(moves.map((m) => [m.node, ...m.delta.map((d) => +d.toFixed(6))])).toEqual([
      [0, 0.1, 0, 0.2],
      [2, -0.1, 0, 0.2],
    ]);
    await h.send({ type: 'edit/result', ok: false, nodes: [0, 2], message: 'test' });
    await h.nextFrames(1);

    // both door_L nodes, selection axes: they lie along +Y, so the gizmo's X axis points along vehicle +Y
    await h.page.click('#selAll');
    await h.page.selectOption('#gizmoAxes', 'selection');
    const q = (await st()).gizmo!.quat;
    const xAxis = [1 - 2 * (q[1]! ** 2 + q[2]! ** 2), 2 * (q[0]! * q[1]! + q[3]! * q[2]!), 2 * (q[0]! * q[2]! - q[3]! * q[1]!)];
    expect(xAxis.map((v) => +v.toFixed(6) + 0)).toEqual([0, 1, 0]);
    expect((await st()).hud).toContain("selection's own axes");

    // Ctrl+click node c (another part's, shown by Other wire): the 3D cursor goes there and becomes the pivot
    await h.page.click('#ctxWire');
    [x, y] = await screen(4);
    await h.page.keyboard.down('Control');
    await h.page.mouse.click(x, y);
    await h.page.keyboard.up('Control');
    let e = await st();
    expect(e.cursor3d).toEqual([0, 0.5, 1]);
    expect(e.gizmo!.pivot.map((v) => +v.toFixed(6))).toEqual([0, 0.5, 1]);
    expect(e.hud).toContain('around the 3D cursor');
    expect(await h.page.locator('#pivot').inputValue()).toBe('cursor');
    expect((await st()).sel.nodes).toEqual([0, 1]); // Ctrl+click doesn't change the selection
    await h.screenshot('fixture-e3-cursor-axes.png');
    await h.page.click('#ctxWire');
    await h.page.selectOption('#gizmoAxes', 'vehicle');
    await h.page.selectOption('#pivot', 'centre');
    e = await st();
    expect(e.gizmo!.pivot.map((v) => +v.toFixed(6))).toEqual([0.5, 0.5, 0]);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setEditMode(false));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin mode (S1a): flat canvas + car share the live skin, background material, guides, back to render restores the files', async () => {
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    type V = { __beamngViewer: { setMode(m: string): void } };
    type Skin = {
      mode: boolean;
      materials: string[];
      view?: { layoutLines: number; refLoaded: boolean; maskLoaded: boolean; masks: number; maskUVs: number[]; coverage: number; aspect: number };
      overridden: number;
      centre?: { color: number[]; metallic: number[]; roughness: number[] };
    };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin; layer: string }).skin;
    const layer = async () => (await h.state()).layer;
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    expect(await h.page.evaluate(() => document.body.classList.contains('skinning'))).toBe(true);
    let s = await skin();
    expect(s.mode).toBe(true);
    expect(s.materials).toEqual(['car.skin.politi']); // the material's own name, not the slot
    expect(s.overridden).toBe(1);
    expect(s.view!.layoutLines).toBe(36); // the cube's 12 triangles
    expect(await layer()).toBe('lit'); // the car is lit while painting
    // the reference (current skin colour) and the skin mask come from the host like any texture
    for (let i = 0; i < 50 && h.fromWebview.filter((m) => m.type === 'texture/request').length > replies.length; i++) await h.page.waitForTimeout(50);
    await Promise.all(replies);
    await h.nextFrames(2);
    s = await skin();
    expect(s.view!.refLoaded && s.view!.maskLoaded).toBe(true);
    // the mask is baked through the skin material's triangles (read with the mesh's own UV, like the game)
    expect(s.view!.coverage).toBe(1);
    expect(s.view!.masks).toBe(1);
    // no opacityMapUseUV on the skin stage: the mask is read with the mesh's own UV (set 0), not the skin UV
    expect(s.view!.maskUVs).toEqual([0]);
    // blank skin: white, metallic 0, roughness 0.5
    expect(s.centre!.color).toEqual([255, 255, 255, 255]);
    expect(s.centre!.metallic[0]).toBe(0);
    expect(s.centre!.roughness[0]).toBe(128);

    // background material
    const set = (id: string, v: string) =>
      h.page.locator(`#${id}`).evaluate((el: HTMLInputElement, val) => {
        el.value = val;
        el.dispatchEvent(new Event('input'));
      }, v);
    await set('skinColor', '#ff0000');
    await set('skinMetal', '100');
    await set('skinRough', '20');
    s = await skin();
    expect(s.centre!.color).toEqual([255, 0, 0, 255]);
    expect(s.centre!.metallic[0]).toBe(255);
    expect(s.centre!.roughness[0]).toBe(51);

    // channel view, guides, fit, zoom and pan in the flat view, unlit car
    await h.page.selectOption('#skinChannel', '1');
    await h.page.selectOption('#skinChannel', '0');

    // layout line colour + Contrast: only the lines change, the image under them (and the mask darkening) does not
    type P = { __beamngViewer: { skinFlatPixel(u: number, v: number): number[] } };
    type LS = { color: string; opacity: number; contrast: boolean };
    const lines = async () => ((await h.state()) as unknown as { skin: { lines?: LS } }).skin.lines!;
    const grid = () =>
      h.page.evaluate(() => {
        const out: number[][] = [];
        for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) out.push((window as unknown as P).__beamngViewer.skinFlatPixel((i + 0.5) / 6, (j + 0.5) / 6));
        return out;
      });
    expect(await lines()).toEqual({ color: '#ffffff', opacity: 0.15, contrast: false });
    await h.page.click('#gLayout'); // lines off: sample the image alone
    const before = await grid();
    await h.page.locator('#gLineColor').fill('#ff0000');
    await h.page.locator('#gLineOpacity').fill('40');
    await h.page.click('#gContrast');
    expect(await grid()).toEqual(before);
    await h.page.click('#gLayout');
    expect(await lines()).toEqual({ color: '#ff0000', opacity: 0.4, contrast: true });
    await h.page.click('#gContrast');
    await h.page.locator('#gLineColor').fill('#ffffff');
    await h.page.locator('#gLineOpacity').fill('15');
    expect(await lines()).toEqual({ color: '#ffffff', opacity: 0.15, contrast: false });

    for (const id of ['gLayout', 'gMask', 'gRef', 'gRef', 'skinLit']) await h.page.click(`#${id}`);
    expect(await layer()).toBe('full');
    await h.page.click('#skinLit');
    await h.page.click('#skinFit');
    const flat = (await h.page.locator('#flat').boundingBox())!;
    await h.page.mouse.move(flat.x + flat.width / 2, flat.y + flat.height / 2);
    await h.page.mouse.wheel(0, -300);
    await h.page.mouse.down({ button: 'right' });
    await h.page.mouse.move(flat.x + flat.width / 2 + 60, flat.y + flat.height / 2 + 30, { steps: 3 });
    await h.page.mouse.up({ button: 'right' });
    await h.nextFrames(2);
    await h.screenshot('fixture-skin.png');

    // Hide mesh: hover highlights the mesh under the pointer on the flat skin, a click hides its layout lines and
    // mask (remembered per vehicle); Show hidden brings them back; Esc ends the pick mode
    type HU = { hidden: string[]; found: string[]; picking: boolean; hovered?: string; meshes: string[] };
    type HV = { __beamngViewer: { skinMeshClient(mesh: string): number[] | undefined } };
    const hu = async () => ((await h.state()) as unknown as { skin: { hiddenUv: HU; view: { layoutLines: number } } }).skin;
    let st = await hu();
    expect(st.hiddenUv).toMatchObject({ hidden: [], found: [], picking: false });
    expect(st.hiddenUv.meshes.length).toBeGreaterThan(0);
    const allLines = st.view.layoutLines;
    await h.page.click('#skinHideMesh');
    expect((await hu()).hiddenUv.picking).toBe(true);
    const target = st.hiddenUv.meshes[0]!;
    const at = (await h.page.evaluate((m) => (window as unknown as HV).__beamngViewer.skinMeshClient(m), target))!;
    await h.page.mouse.move(at[0]!, at[1]!);
    st = await hu();
    expect(st.hiddenUv.hovered).toBeTruthy();
    const picked = st.hiddenUv.hovered!;
    await h.page.mouse.click(at[0]!, at[1]!);
    st = await hu();
    expect(st.hiddenUv.hidden).toContain(picked);
    expect(st.hiddenUv.found).toContain(picked);
    expect(st.hiddenUv.meshes).not.toContain(picked);
    expect(st.view.layoutLines).toBeLessThan(allLines);
    expect(await h.page.locator('#skinShowMeshes').textContent()).toBe('Show hidden (1)');
    await h.page.keyboard.press('Escape');
    expect((await hu()).hiddenUv.picking).toBe(false);
    await h.page.click('#skinShowMeshes');
    st = await hu();
    expect(st.hiddenUv).toMatchObject({ hidden: [], found: [] });
    expect(st.view.layoutLines).toBe(allLines);

    // back to render: the skin stage draws from its files again, the layer is restored
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    s = await skin();
    expect(s.mode).toBe(false);
    expect(s.overridden).toBe(0);
    expect(await layer()).toBe('full');
    // JBeam <-> Skin directly
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('jbeam'));
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    expect((await skin()).mode).toBe(true);
    expect(await h.page.evaluate(() => document.body.classList.contains('editing'))).toBe(false);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin layout (U1): car | tool rail | skin | layers dock, car and skin equal; the dividers drag, double-click resets, and the car renderer follows', async () => {
    type V = { __beamngViewer: { setMode(m: string): void } };
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.nextFrames(2);
    const box = async (sel: string) => (await h.page.locator(sel).boundingBox())!;
    const boxes = async () => ({ bar: await box('#skinbar'), car: await box('#view'), rail: await box('#skinTools'), flat: await box('#flat'), dock: await box('#skinPanel') });
    const viewport = h.page.viewportSize()!;
    let b = await boxes();
    // side by side under the top bar, in this order, nothing overlapping
    for (const k of ['car', 'rail', 'flat', 'dock'] as const) expect(Math.abs(b[k].y - (b.bar.y + b.bar.height))).toBeLessThan(2);
    expect(b.car.x).toBe(0);
    expect(Math.abs(b.rail.x - (b.car.x + b.car.width))).toBeLessThan(1.5);
    expect(Math.abs(b.flat.x - (b.rail.x + b.rail.width))).toBeLessThan(1.5);
    expect(Math.abs(b.dock.x - (b.flat.x + b.flat.width))).toBeLessThan(1.5);
    expect(Math.abs(b.dock.x + b.dock.width - viewport.width)).toBeLessThan(1.5);
    expect(Math.abs(b.car.width - b.flat.width)).toBeLessThan(2); // equal by default
    // the tool buttons are in the rail
    const sel = await box('#toolSelect');
    expect(sel.x).toBeGreaterThanOrEqual(b.rail.x);
    expect(sel.x + sel.width).toBeLessThanOrEqual(b.rail.x + b.rail.width);

    const drag = async (id: string, dx: number) => {
      const s = await box(`#${id}`);
      await h.page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
      await h.page.mouse.down();
      await h.page.mouse.move(s.x + s.width / 2 + dx, s.y + s.height / 2, { steps: 4 });
      await h.page.mouse.up();
      await h.nextFrames(2);
    };
    await drag('splitCar', 100);
    let a = await boxes();
    expect(a.car.width - b.car.width).toBeGreaterThan(95);
    expect(b.flat.width - a.flat.width).toBeGreaterThan(95);
    expect(Math.abs(a.rail.x - (a.car.x + a.car.width))).toBeLessThan(1.5);
    // the car's renderer was resized to the new width
    const px = await h.page.evaluate(() => {
      const c = document.getElementById('view') as HTMLCanvasElement;
      return { w: c.width, cw: c.clientWidth, dpr: window.devicePixelRatio };
    });
    expect(Math.abs(px.w - px.cw * px.dpr)).toBeLessThan(2);
    await drag('splitDock', -60);
    a = await boxes();
    expect(a.dock.width - b.dock.width).toBeGreaterThan(55);
    expect(Math.abs(a.dock.x - (a.flat.x + a.flat.width))).toBeLessThan(1.5);
    // the car keeps its share of the space when the dock grows
    const layout = async () => ((await h.state()) as unknown as { skin: { layout: { carFrac: number; dock: number } } }).skin.layout;
    expect((await layout()).carFrac).toBeGreaterThan(0.55);
    // limits: a view never collapses
    await drag('splitCar', -2000);
    expect((await box('#view')).width).toBeGreaterThanOrEqual(159);
    // double-click: equal again, default dock
    await h.page.dblclick('#splitCar');
    await h.page.dblclick('#splitDock');
    await h.nextFrames(2);
    a = await boxes();
    expect(Math.abs(a.car.width - a.flat.width)).toBeLessThan(2);
    expect(Math.round(a.dock.width)).toBe(Math.round(b.dock.width));
    expect(await layout()).toMatchObject({ carFrac: 0.5, dock: 300 });
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin files (S1b): save before the first export, PNGs at the picked size, red-only or grey data maps, open, new, errors, host commands', async () => {
    type V = { __beamngViewer: { setMode(m: string): void } };
    type SkinFile = { doc: SkinDoc; path?: string; dirty: boolean; note: string; centre?: { color: number[] } };
    const skin = async () => ((await h.state()) as unknown as { skin: SkinFile }).skin;
    /** the next message of this type the webview sends after `from` */
    const next = async <T extends WebviewToHost['type']>(type: T, from: number): Promise<Extract<WebviewToHost, { type: T }>> => {
      for (let i = 0; i < 200; i++) {
        const m = h.fromWebview.slice(from).find((x) => x.type === type);
        if (m) return m as Extract<WebviewToHost, { type: T }>;
        await h.page.waitForTimeout(25);
      }
      throw new Error(`no ${type} from the webview`);
    };
    const result = async (r: Omit<Extract<HostToWebview, { type: 'skin/result' }>, 'type'>) => {
      await h.send({ type: 'skin/result', ...r });
      await h.nextFrames(1);
    };
    const set = (id: string, v: string) =>
      h.page.locator(`#${id}`).evaluate((el: HTMLInputElement, val) => {
        el.value = val;
        el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input'));
      }, v);
    /** decode an exported PNG in the browser and read its centre pixel */
    const pixel = async (bytes: unknown): Promise<number[]> => {
      const arr = bytes instanceof Uint8Array ? Array.from(bytes) : Object.values(bytes as Record<string, number>);
      return h.page.evaluate(async (a) => {
        const bmp = await createImageBitmap(new Blob([new Uint8Array(a)], { type: 'image/png' }));
        const c = document.createElement('canvas');
        c.width = bmp.width;
        c.height = bmp.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(bmp, 0, 0);
        return [...Array.from(ctx.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data), bmp.width, bmp.height];
      }, arr);
    };

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await set('skinColor', '#336699');
    await set('skinMetal', '100');
    await set('skinRough', '20');
    let s = await skin();
    expect(s.dirty).toBe(true);
    expect(s.path).toBeUndefined();
    const aspect = s.doc.width / s.doc.height;

    // export size: the picked width, height keeps the aspect
    await set('skinSize', '1024');
    s = await skin();
    expect([s.doc.width, s.doc.height]).toEqual([1024, Math.round(1024 / aspect)]);

    // Export on a never-saved project: save first (host asks where), then the PNGs
    let at = h.fromWebview.length;
    await h.page.click('#skinExport');
    const save = await next('skin/save', at);
    expect(save.path).toBeUndefined();
    expect(save.doc.background).toEqual({ color: '#336699', metallic: 1, roughness: 0.2 });
    // the undo steps go along, for the history file next to the project
    expect(save.history?.undo.length).toBeGreaterThan(0);
    at = h.fromWebview.length;
    await result({ action: 'save', ok: true, path: 'C:\\mods\\police\\skins\\test.skin.json', doc: { ...save.doc, name: 'test' } });
    let exp = await next('skin/export', at);
    expect(exp.path).toBe('C:\\mods\\police\\skins\\test.skin.json');
    expect(exp.data).toBe('red');
    expect(exp.files.map((f) => f.map)).toEqual(['color', 'metallic', 'roughness']);
    const h2 = Math.round(1024 / aspect);
    expect(await pixel(exp.files[0]!.bytes)).toEqual([0x33, 0x66, 0x99, 255, 1024, h2]);
    expect(await pixel(exp.files[1]!.bytes)).toEqual([255, 0, 0, 255, 1024, h2]); // red channel only
    expect(await pixel(exp.files[2]!.bytes)).toEqual([51, 0, 0, 255, 1024, h2]);
    await result({ action: 'export', ok: true, path: exp.path, files: ['C:\\mods\\police\\skins\\test\\test.png', 'C:\\mods\\police\\skins\\test\\test_metallic.png', 'C:\\mods\\police\\skins\\test\\test_roughness.png'] });
    s = await skin();
    expect(s.dirty).toBe(false);
    expect(s.doc.name).toBe('test');
    expect(s.note).toBe('Exported 3 PNGs to C:\\mods\\police\\skins\\test: test.png, test_metallic.png, test_roughness.png');

    // a saved project is saved again by every export (to its own file, no dialog); grey data maps
    await set('skinData', 'grey');
    at = h.fromWebview.length;
    await h.page.click('#skinExport');
    const again = await next('skin/save', at);
    expect([again.path, again.saveAs, again.auto]).toEqual(['C:\\mods\\police\\skins\\test.skin.json', false, undefined]);
    expect(h.fromWebview.slice(at).some((m) => m.type === 'skin/export')).toBe(false);
    await result({ action: 'save', ok: true, path: again.path, doc: again.doc });
    exp = await next('skin/export', at);
    expect(await pixel(exp.files[1]!.bytes)).toEqual([255, 255, 255, 255, 1024, h2]);
    await result({ action: 'export', ok: true, path: exp.path, files: [] });

    // Open: the host's document replaces the canvas
    at = h.fromWebview.length;
    await h.page.click('#skinOpen');
    expect((await next('skin/open', at)).dirty).toBe(false);
    const opened: SkinDoc = { version: 1, name: 'other', vehicle: 'fixture', width: 2048, height: 1024, background: { color: '#00ff00', metallic: 0, roughness: 1 }, layers: [] };
    await result({ action: 'open', ok: true, path: '/m/skins/other.skin.json', doc: opened, message: 'made for fixture' });
    s = await skin();
    expect(s.doc).toEqual(opened);
    expect(s.path).toBe('/m/skins/other.skin.json');
    expect(s.centre!.color).toEqual([0, 255, 0, 255]);
    expect(await h.page.locator('#skinSize').inputValue()).toBe('2048');
    expect(await h.page.locator('#skinColor').inputValue()).toBe('#00ff00');
    expect(s.note).toBe('Opened other.skin.json (made for fixture)');

    // New on a saved project with changes: they're saved first, nothing to ask
    await set('skinColor', '#123456');
    at = h.fromWebview.length;
    await h.page.click('#skinNew');
    const before = await next('skin/save', at);
    expect([before.auto, before.path, before.doc.background.color]).toEqual([true, '/m/skins/other.skin.json', '#123456']);
    expect((await next('skin/new', at)).dirty).toBe(false);
    await result({ action: 'new', ok: true, doc: null });
    s = await skin();
    expect([s.dirty, s.path, s.doc.name, s.doc.background.color]).toEqual([false, undefined, 'new_skin', '#ffffff']);
    // the answer for the project that was closed changes nothing
    await result({ action: 'save', ok: true, auto: true, path: '/m/skins/other.skin.json', doc: { ...before.doc, name: 'other' } });
    expect([(await skin()).path, (await skin()).doc.name]).toEqual([undefined, 'new_skin']);

    // New on a never-saved project with changes: the host asks; cancelled keeps everything
    await set('skinColor', '#654321');
    at = h.fromWebview.length;
    await h.page.click('#skinNew');
    expect((await next('skin/new', at)).dirty).toBe(true);
    await result({ action: 'new', ok: false, cancelled: true });
    s = await skin();
    expect([s.dirty, s.doc.background.color, s.note]).toEqual([true, '#654321', '']);

    // a failed save is shown, not swallowed; Save as from the host (the VS Code test path)
    at = h.fromWebview.length;
    await h.page.click('#skinSave');
    expect((await next('skin/save', at)).saveAs).toBe(false);
    await result({ action: 'save', ok: false, message: 'disk full' });
    expect((await skin()).note).toBe('⚠ Save failed: disk full');
    at = h.fromWebview.length;
    await h.send({ type: 'skin/command', action: 'saveAs' });
    expect((await next('skin/save', at)).saveAs).toBe(true);
    await result({ action: 'saveAs', ok: false, cancelled: true });
    expect(await h.page.locator('#hud').innerText()).toContain('🎨 new_skin (not saved)');

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin autosave + history file: a saved project saves itself after a change (not mid-change) with its undo steps; reopened, undo goes on', async () => {
    type V = { __beamngViewer: { setMode(m: string): void } };
    type SkinFile = { doc: SkinDoc; path?: string; dirty: boolean; note: string; undo: number; redo: number };
    const skin = async () => ((await h.state()) as unknown as { skin: SkinFile }).skin;
    const hud = () => h.page.locator('#hud').innerText();
    const saves = (from: number) => h.fromWebview.slice(from).filter((m): m is Extract<WebviewToHost, { type: 'skin/save' }> => m.type === 'skin/save');
    const bg = (color: string) => ({ color, metallic: 0, roughness: 0.5 });
    // an undo step as the editor makes it (guides always listed, so undo can take a first guide away)
    const snap = (color: string) => JSON.stringify({ width: 1024, height: 512, background: bg(color), layers: [], guides: [] });

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    const doc: SkinDoc = { version: 1, name: 'auto', vehicle: 'fixture', width: 1024, height: 512, background: bg('#0000ff'), layers: [] };
    // opened with its history file: two steps to undo (red, then green), one to redo (yellow)
    await h.send({ type: 'skin/result', action: 'open', ok: true, path: 'D:/mods/police/skins/auto.skin.json', doc, history: { undo: [snap('#ff0000'), snap('#00ff00')], redo: [snap('#ffff00')] } });
    await h.nextFrames(1);
    let s = await skin();
    expect([s.undo, s.redo, s.dirty]).toEqual([2, 1, false]);
    expect(await hud()).toContain('🎨 auto · saved');

    // a colour still being picked is not saved, however long it takes
    const at = h.fromWebview.length;
    const colour = h.page.locator('#skinColor');
    await colour.evaluate((el: HTMLInputElement) => {
      el.value = '#808080';
      el.dispatchEvent(new Event('input'));
    });
    expect(await hud()).toContain('🎨 auto · saving…');
    await h.page.waitForTimeout(2500);
    expect(saves(at)).toEqual([]);
    // picked: saved by itself shortly after, with the undo steps (a new one on top; the redo step is gone)
    await colour.evaluate((el: HTMLInputElement) => el.dispatchEvent(new Event('change')));
    for (let i = 0; i < 160 && !saves(at).length; i++) await h.page.waitForTimeout(25);
    const [save, ...more] = saves(at);
    expect(more).toEqual([]);
    expect([save!.auto, save!.path, save!.saveAs, save!.doc.background.color]).toEqual([true, 'D:/mods/police/skins/auto.skin.json', false, '#808080']);
    expect(save!.history).toEqual({ undo: [snap('#ff0000'), snap('#00ff00'), snap('#0000ff')], redo: [] });
    // changed again while it was being written: still unsaved when the answer comes, and saved again
    const at2 = h.fromWebview.length;
    await h.page.locator('#skinUndo').click();
    await h.send({ type: 'skin/result', action: 'save', ok: true, auto: true, path: save!.path, doc: save!.doc });
    await h.nextFrames(1);
    s = await skin();
    expect([s.dirty, s.doc.background.color]).toEqual([true, '#0000ff']);
    expect(s.note).not.toMatch(/Saved/); // an autosave says nothing (the project line says saved)
    for (let i = 0; i < 160 && !saves(at2).length; i++) await h.page.waitForTimeout(25);
    expect(saves(at2)[0]).toMatchObject({ auto: true, history: { undo: [snap('#ff0000'), snap('#00ff00')], redo: [snap('#808080')] } });
    await h.send({ type: 'skin/result', action: 'save', ok: true, auto: true, path: save!.path, doc: saves(at2)[0]!.doc });
    await h.nextFrames(1);
    expect((await skin()).dirty).toBe(false);
    // and the steps from the file undo like any other: back to green, then red
    await h.page.locator('#skinUndo').click();
    await h.page.locator('#skinUndo').click();
    expect((await skin()).doc.background.color).toBe('#ff0000');
    // a failed autosave is shown
    await h.send({ type: 'skin/result', action: 'save', ok: false, auto: true, path: save!.path, message: 'disk full' });
    await h.nextFrames(1);
    expect((await skin()).note).toBe('⚠ Autosave failed: disk full');

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin locate: Ctrl+click on the car or the flat skin marks the same spot in both views; Esc clears', async () => {
    type V = {
      __beamngViewer: { setMode(m: string): void; worldScreen(p: [number, number, number]): [number, number]; focus(p: number[], from: number[], dist: number): void };
    };
    type Locate = { uv?: [number, number]; note: string; car: number[][]; flat: number };
    const locate = async () => ((await h.state()) as unknown as { skin: { locate: Locate } }).skin.locate;
    const ctrlClick = async (x: number, y: number) => {
      await h.page.keyboard.down('Control');
      await h.page.mouse.click(x, y);
      await h.page.keyboard.up('Control');
      await h.nextFrames(1);
    };
    // the fixture's skin UVs (uvs2) span the triangle (0.75,0.25) (0.25,0.75) (0.25,0.25)
    const inSkinTriangle = ([u, v]: [number, number]) => u >= 0.25 - 1e-4 && v >= 0.25 - 1e-4 && u + v <= 1 + 1e-4;
    /** the 'skinned' instance: the body cube (half size 0.2) moved to (1, 1, 0) */
    const onSkinnedCube = (p: number[]) => Math.abs(p[0]! - 1) <= 0.201 && Math.abs(p[1]! - 1) <= 0.201 && Math.abs(p[2]!) <= 0.201;

    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.page.click('#skinFit');
    await h.nextFrames(2);

    // car -> flat: the skin UV under the pointer, one marker on the flat skin, the car marker on the cube
    // look at the skinned cube from outside the fixture (no other cube in between)
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([1, 1, 0], [1, 1, 0.6], 2));
    await h.nextFrames(1);
    let [x, y] = await h.page.evaluate(() => (window as unknown as V).__beamngViewer.worldScreen([1, 1, 0]));
    await ctrlClick(x, y);
    let l = await locate();
    expect(l.uv && inSkinTriangle(l.uv)).toBe(true);
    expect(l.flat).toBe(1);
    expect(l.car.length).toBeGreaterThanOrEqual(1);
    expect(onSkinnedCube(l.car[0]!)).toBe(true);
    expect(l.note).toContain('📍 Skin u ');
    expect(await h.page.locator('#hud').innerText()).toContain(l.note);

    // a car spot without a skin material says so
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([0, 0, 0], [-1, -1, 0.6], 2));
    await h.nextFrames(1);
    [x, y] = await h.page.evaluate(() => (window as unknown as V).__beamngViewer.worldScreen([0, 0, 0]));
    await ctrlClick(x, y);
    l = await locate();
    expect(l.note).toContain('No skin here');
    expect([l.uv, l.flat, l.car.length]).toEqual([undefined, 0, 1]);

    // flat -> car: a point inside the skin triangle (a little up-left of the centre, i.e. u, v < 0.5)
    const flat = (await h.page.locator('#flat').boundingBox())!;
    await ctrlClick(flat.x + flat.width / 2 - 12, flat.y + flat.height / 2 - 12);
    l = await locate();
    expect(l.uv![0]).toBeLessThan(0.5);
    expect(l.uv![1]).toBeLessThan(0.5);
    expect(l.flat).toBe(1);
    expect(l.car.length).toBeGreaterThanOrEqual(1);
    expect(l.car.every(onSkinnedCube)).toBe(true);
    expect(l.note).toMatch(/spot\(s\) on the car \(skinned\)/);

    // a point of the image no triangle uses
    // (low on the right: the layers panel covers the upper right)
    await ctrlClick(flat.x + flat.width * 0.8, flat.y + flat.height * 0.75);
    l = await locate();
    expect(l.uv![0]).toBeGreaterThan(0.75); // right of the skin triangle
    expect(l.car).toEqual([]);
    expect(l.note).toContain('no part of the car shows this point');

    // Esc clears both views; leaving Skin mode clears too
    await ctrlClick(flat.x + flat.width / 2 - 12, flat.y + flat.height / 2 - 12);
    await h.page.keyboard.press('Escape');
    l = await locate();
    expect([l.note, l.flat, l.car.length]).toEqual(['', 0, 0]);
    await ctrlClick(flat.x + flat.width / 2 - 12, flat.y + flat.height / 2 - 12);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    l = await locate();
    expect([l.note, l.flat, l.car.length]).toEqual(['', 0, 0]);
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin mode on a config without a skin: slots paint through the skin template the host offers, and get their own material back after', async () => {
    type V = {
      __beamngViewer: { setMode(m: string): void; worldScreen(p: [number, number, number]): [number, number]; focus(p: number[], from: number[], dist: number): void };
    };
    type Skin = { templates: string[]; materials: string[]; overridden: number; locate: { note: string; uv?: [number, number] } };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    for (const m of MESSAGES) await h.send(m);
    // the host's offer for the plain 'paint' slot (the body cube at the origin): the vehicle's skin material
    const mats = MESSAGES.find((m) => m.type === 'materials') as Extract<HostToWebview, { type: 'materials' }>;
    await h.send({ type: 'materials', materials: {}, skinTemplates: { paint: mats.materials.livery! } });
    await h.nextFrames(2);
    const before = await h.state();
    expect((await skin()).templates).toEqual([]); // only in Skin mode

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    let s = await skin();
    expect(s.templates).toEqual(['car.skin.politi']);
    expect(s.materials).toEqual(['car.skin.politi']);
    expect(s.overridden).toBe(2); // the equipped skin + the template
    expect(await h.page.locator('#hud').innerText()).toContain('This config has no skin: the editor paints through car.skin.politi');
    // the body cube now shows the skin: Ctrl+click finds a skin UV there
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([0, 0, 0], [-1, -1, 0.6], 2));
    await h.nextFrames(1);
    const [x, y] = await h.page.evaluate(() => (window as unknown as V).__beamngViewer.worldScreen([0, 0, 0]));
    await h.page.keyboard.down('Control');
    await h.page.mouse.click(x, y);
    await h.page.keyboard.up('Control');
    await h.nextFrames(1);
    s = await skin();
    expect(s.locate.note).toContain('📍 Skin u ');

    // back to Render: the slot has its own material again
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    s = await skin();
    expect([s.templates, s.overridden]).toEqual([[], 0]);
    // every slot draws with its own colour again (the template material stays cached, unused)
    const colors = (st: unknown) => (st as { materialColors: Record<string, number[]> }).materialColors;
    const after = colors(await h.state());
    expect(Object.fromEntries(Object.keys(colors(before)).map((k) => [k, after[k]]))).toEqual(colors(before));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin shapes (S2a): draw rect/ellipse/line/polygon, select + move, fill, undo/redo, layers panel, keys; shapes paint all three maps and are saved', async () => {
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        skinSample(u: number, v: number): { color: number[]; metallic: number[]; roughness: number[] };
      };
    };
    type Shape = { id: string; name: string; kind: string; visible: boolean; locked: boolean; box?: { x: number; y: number; w: number; h: number }; points?: number[][]; width?: number; material: { color: string } };
    type Skin = { doc: { layers: Shape[]; height: number; width: number }; tool: string; selection: string[]; undo: number; redo: number };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const sample = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinSample(a!, b!), [u, v]);
    const drag = async (a: [number, number], b: [number, number]) => {
      const [x0, y0] = await at(...a);
      const [x1, y1] = await at(...b);
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 4 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    };
    const click = async (u: number, v: number, mods: string[] = []) => {
      const [x, y] = await at(u, v);
      for (const m of mods) await h.page.keyboard.down(m);
      await h.page.mouse.click(x, y);
      for (const m of mods) await h.page.keyboard.up(m);
      await h.nextFrames(1);
    };
    const near = (a: number, b: number, eps = 0.01) => Math.abs(a - b) <= eps;

    for (const m of MESSAGES) await h.send(m);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(2);
    expect((await skin()).doc.layers).toEqual([]);
    expect(await h.page.locator('#layerList').innerText()).toContain('No layers yet');

    // rectangle (key R): drag corner to corner; the tool goes back to Select with the new shape selected
    await h.page.keyboard.press('r');
    expect((await skin()).tool).toBe('rect');
    await drag([0.35, 0.45], [0.5, 0.6]);
    let s = await skin();
    expect(s.doc.layers.map((l) => l.kind)).toEqual(['rect']);
    const rect = s.doc.layers[0]!;
    expect(near(rect.box!.x, 0.425) && near(rect.box!.y, 0.525) && near(rect.box!.w, 0.15) && near(rect.box!.h, 0.15)).toBe(true);
    expect([s.tool, s.selection, s.undo]).toEqual(['select', [rect.id], 1]);
    // it paints all three maps with the fill for new shapes (navy, metal 0.08, rough 0.48)
    let px = await sample(0.425, 0.525);
    expect([px.color, px.metallic[0], px.roughness[0]]).toEqual([[0, 7, 20, 255], 20, 122]);

    // fill of the selection: one undo step
    await h.page.locator('#fillColor').evaluate((el: HTMLInputElement) => {
      el.value = '#ffff06';
      el.dispatchEvent(new Event('input'));
      el.dispatchEvent(new Event('change'));
    });
    s = await skin();
    expect([s.doc.layers[0]!.material.color, s.undo]).toEqual(['#ffff06', 2]);
    expect((await sample(0.425, 0.525)).color).toEqual([255, 255, 6, 255]);

    // ellipse (button), line (key L), polygon (key P: three clicks + Enter)
    await h.page.click('#toolEllipse');
    await drag([0.52, 0.62], [0.6, 0.7]);
    await h.page.keyboard.press('l');
    await drag([0.3, 0.75], [0.45, 0.75]);
    await h.page.keyboard.press('p');
    for (const [u, v] of [[0.6, 0.75], [0.68, 0.75], [0.64, 0.85]] as const) await click(u, v);
    expect(await h.page.locator('#hud').innerText()).toContain('3 points');
    await h.page.keyboard.press('Enter');
    s = await skin();
    expect(s.doc.layers.map((l) => l.kind)).toEqual(['rect', 'ellipse', 'line', 'polygon']);
    const [, ellipse, line, poly] = s.doc.layers as [Shape, Shape, Shape, Shape];
    expect(line.width! * s.doc.height).toBeCloseTo(16, 5);
    expect(poly.points!.length).toBe(3);
    expect(s.selection).toEqual([poly.id]);
    expect((await sample(0.64, 0.78)).color).toEqual([255, 255, 6, 255]); // drawn with the last fill (yellow)

    // select + move: drag the rectangle; undo / redo
    await h.page.keyboard.press('v');
    await drag([0.4, 0.5], [0.45, 0.5]);
    s = await skin();
    const moved = s.doc.layers[0]!.box!.x;
    expect(near(moved, 0.475)).toBe(true);
    const undoBefore = s.undo;
    await h.page.keyboard.press('Control+z');
    expect(near((await skin()).doc.layers[0]!.box!.x, 0.425)).toBe(true);
    await h.page.keyboard.press('Control+y');
    s = await skin();
    expect([near(s.doc.layers[0]!.box!.x, moved, 1e-9), s.undo]).toEqual([true, undoBefore]);

    // Shift+click adds to the selection; Delete removes both; undo brings them back
    await click(0.475, 0.525);
    await click(0.56, 0.66, ['Shift']);
    expect((await skin()).selection).toEqual([rect.id, ellipse.id]);
    await h.page.keyboard.press('Delete');
    expect((await skin()).doc.layers.map((l) => l.kind)).toEqual(['line', 'polygon']);
    await h.page.keyboard.press('Control+z');
    expect((await skin()).doc.layers.map((l) => l.kind)).toEqual(['rect', 'ellipse', 'line', 'polygon']);

    // layers panel: top layer first; hide, lock, rename, raise, select from the list
    const rows = h.page.locator('#layerList .lrow');
    expect(await rows.count()).toBe(4);
    expect(await rows.nth(0).getAttribute('data-id')).toBe(poly.id);
    await rows.nth(0).locator('.eye').click();
    expect((await skin()).doc.layers[3]!.visible).toBe(false);
    expect((await sample(0.64, 0.78)).color).not.toEqual([255, 255, 6, 255]);
    await h.page.locator(`#layerList .lrow[data-id="${line.id}"] .lock`).click();
    await click(0.375, 0.75); // a locked line can't be picked on the canvas
    expect((await skin()).selection).toEqual([]);
    await h.page.locator(`#layerList .lrow[data-id="${rect.id}"] .lname`).dblclick();
    await h.page.locator('#layerList input.lname').fill('Navy block');
    await h.page.keyboard.press('Enter');
    expect((await skin()).doc.layers[0]!.name).toBe('Navy block');
    await h.page.locator(`#layerList .lrow[data-id="${rect.id}"]`).click();
    await h.page.click('#layerUp');
    expect((await skin()).doc.layers.map((l) => l.id)).toEqual([ellipse.id, rect.id, line.id, poly.id]);

    // Ctrl+D duplicates above the original; arrows nudge by one export pixel; Esc deselects
    await h.page.keyboard.press('Control+d');
    s = await skin();
    expect(s.doc.layers.length).toBe(5);
    const copy = s.doc.layers[2]!;
    expect([copy.name, s.selection]).toEqual(['Navy block copy', [copy.id]]);
    const x0 = copy.box!.x;
    await h.page.keyboard.press('ArrowRight');
    expect((await skin()).doc.layers[2]!.box!.x).toBeCloseTo(x0 + 1 / s.doc.width, 9);
    await h.page.keyboard.press('Escape');
    expect((await skin()).selection).toEqual([]);

    // Save sends the layers along
    const from = h.fromWebview.length;
    await h.page.click('#skinSave');
    await h.nextFrames(1);
    const save = h.fromWebview.slice(from).find((m) => m.type === 'skin/save') as Extract<WebviewToHost, { type: 'skin/save' }>;
    expect(save.doc.layers.map((l) => l.id)).toEqual((await skin()).doc.layers.map((l) => l.id));
    await h.send({ type: 'skin/result', action: 'saveAs', ok: false, cancelled: true });

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 90_000);

  it('Skin uploads: a moved shape updates only its area on the GPU, and the flat view shows it at the new place', async () => {
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        skinFlatPixel(u: number, v: number): number[];
      };
    };
    type Skin = { doc: { layers: Array<{ id: string; box?: { x: number } }> }; upload: { kind: string; rect?: number[] } };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const flat = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinFlatPixel(a!, b!), [u, v]);
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const drag = async (a: [number, number], b: [number, number]) => {
      const [x0, y0] = await at(...a);
      const [x1, y1] = await at(...b);
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 4 });
      await h.page.mouse.up();
      await h.nextFrames(2);
    };
    const close = (a: number[], b: number[]) => a.slice(0, 3).every((x, i) => Math.abs(x - b[i]!) <= 3);

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    // plain colour view: no layout lines, mask or reference over the image
    for (const id of ['gLayout', 'gMask']) if (await h.page.locator(`#${id}`).isChecked()) await h.page.click(`#${id}`);
    if (await h.page.locator('#gRef').isChecked()) await h.page.click('#gRef');
    await h.page.click('#skinFit');
    await h.nextFrames(2);
    const white = [255, 255, 255];
    const p0 = await flat(0.42, 0.52);
    // (an earlier test changed the canvas size: the GPU copy must follow, not keep the old image)
    expect(close(p0, white), JSON.stringify(p0)).toBe(true);

    // draw a navy-ish square, then move it right: only the old + new area is uploaded
    await h.page.locator('#fillColor').evaluate((el: HTMLInputElement) => {
      el.value = '#204080';
      el.dispatchEvent(new Event('input'));
      el.dispatchEvent(new Event('change'));
    });
    await h.page.keyboard.press('r');
    await drag([0.38, 0.48], [0.46, 0.56]);
    expect(close(await flat(0.42, 0.52), [0x20, 0x40, 0x80])).toBe(true);
    await drag([0.42, 0.52], [0.5, 0.52]);
    const s = await skin();
    expect(s.upload.kind).toBe('partial');
    const [x0, y0, x1, y1] = s.upload.rect!;
    const W = 2048;
    expect((x1! - x0!) * (y1! - y0!)).toBeLessThan(W * (W / 2) * 0.1); // a small part of the 2048-wide canvas
    // the GPU copy matches: square at the new place, background where it was
    expect(close(await flat(0.5, 0.52), [0x20, 0x40, 0x80])).toBe(true);
    expect(close(await flat(0.39, 0.52), white)).toBe(true);
    // undo moves it back (again a partial upload)
    await h.page.keyboard.press('Control+z');
    await h.nextFrames(2);
    expect(close(await flat(0.42, 0.52), [0x20, 0x40, 0x80])).toBe(true);
    expect(close(await flat(0.53, 0.52), white)).toBe(true);

    // a background change uploads nothing: the views blend it under the layers (and the square stays on top)
    const before = (await skin()) as Skin & { uploads: { full: number; partial: number } };
    await h.page.locator('#skinColor').evaluate((el: HTMLInputElement) => {
      el.value = '#c03020';
      el.dispatchEvent(new Event('input'));
    });
    await h.nextFrames(2);
    const after = (await skin()) as Skin & { uploads: { full: number; partial: number } };
    expect(after.uploads).toEqual(before.uploads);
    expect(close(await flat(0.53, 0.52), [0xc0, 0x30, 0x20])).toBe(true);
    expect(close(await flat(0.42, 0.52), [0x20, 0x40, 0x80])).toBe(true);

    for (const id of ['gLayout', 'gMask']) await h.page.click(`#${id}`);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin handles (S2b): resize, rotate (Shift snaps), polygon points, group scale; placement panel; opacity', async () => {
    type H = { kind: string; hx?: number; hy?: number; index?: number; corner?: number; at: [number, number] };
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        skinHandles(): H[];
      };
    };
    type Shape = { id: string; kind: string; rotation: number; opacity: number; box?: { x: number; y: number; w: number; h: number }; points?: number[][] };
    type Skin = { doc: { layers: Shape[]; height: number; width: number }; selection: string[]; undo: number };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const handles = () => h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinHandles());
    const dragPx = async ([x0, y0]: [number, number], [x1, y1]: [number, number], mods: string[] = []) => {
      await h.page.mouse.move(x0, y0);
      for (const m of mods) await h.page.keyboard.down(m);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 5 });
      await h.page.mouse.up();
      for (const m of mods) await h.page.keyboard.up(m);
      await h.nextFrames(1);
    };
    const drag = async (a: [number, number], b: [number, number]) => dragPx(await at(...a), await at(...b));
    const setField = async (id: string, value: string, events: string[] = ['change']) => {
      await h.page.locator(`#${id}`).evaluate(
        (el: HTMLInputElement, [v, ev]) => {
          el.value = v as string;
          for (const e of ev as string[]) el.dispatchEvent(new Event(e));
        },
        [value, events] as const,
      );
      await h.nextFrames(1);
    };
    const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    expect(await h.page.locator('#skinPlace').evaluate((el) => el.classList.contains('on'))).toBe(false);

    // a rectangle: 8 resize handles + rotate; the bottom-right one resizes with the top-left fixed
    await h.page.keyboard.press('r');
    await drag([0.3, 0.4], [0.4, 0.5]);
    let hs = await handles();
    expect(hs.map((x) => x.kind).sort()).toEqual([...Array(8).fill('resize'), 'rotate']);
    const br = hs.find((x) => x.hx === 1 && x.hy === 1)!;
    await dragPx(br.at, await at(0.45, 0.6));
    let s = await skin();
    let r = s.doc.layers[0]!;
    const { width: W, height: H } = s.doc;
    expect(near(r.box!.x - r.box!.w / 2, 0.3, 0.004) && near(r.box!.w, 0.15, 0.004) && near(r.box!.h, 0.2, 0.004)).toBe(true);

    // the placement panel shows it in export pixels; typed values move / size / turn it
    expect(await h.page.locator('#skinPlace').evaluate((el) => el.classList.contains('on'))).toBe(true);
    expect(near(Number(await h.page.inputValue('#propW')), 0.15 * W, 0.004 * W)).toBe(true);
    await setField('propX', String(W / 2));
    await setField('propH', '100');
    await setField('propRot', '30');
    s = await skin();
    r = s.doc.layers[0]!;
    expect(near(r.box!.x, 0.5, 1e-6) && near(r.box!.h * H, 100, 1e-6) && near(r.rotation, Math.PI / 6, 1e-6)).toBe(true);

    // rotate handle: Shift snaps the angle to 15° steps
    hs = await handles();
    const rot = hs.find((x) => x.kind === 'rotate')!;
    const [cx, cy] = await at(r.box!.x, r.box!.y);
    await dragPx(rot.at, [cx + 80, cy + 23], ['Shift']);
    r = (await skin()).doc.layers[0]!;
    const steps = r.rotation / (Math.PI / 12);
    expect(near(steps, Math.round(steps), 1e-6)).toBe(true);
    expect(near(r.rotation, Math.PI / 6, 1e-6)).toBe(false);

    // opacity: live while dragging, one undo step
    const undo0 = (await skin()).undo;
    await setField('propOpacity', '60', ['input']);
    await setField('propOpacity', '50', ['input', 'change']);
    s = await skin();
    expect(s.doc.layers[0]!.opacity).toBeCloseTo(0.5);
    expect(s.undo).toBe(undo0 + 1);

    // a polygon: a handle per point; drag one, double-click an edge adds a point, double-click a point removes it
    await h.page.keyboard.press('p');
    for (const [u, v] of [[0.15, 0.35], [0.25, 0.35], [0.25, 0.5]] as const) {
      const [x, y] = await at(u, v);
      await h.page.mouse.click(x, y);
    }
    await h.page.keyboard.press('Enter');
    await h.nextFrames(1);
    hs = await handles();
    expect(hs.filter((x) => x.kind === 'point').length).toBe(3);
    await dragPx(hs.find((x) => x.index === 0)!.at, await at(0.1, 0.3));
    let poly = (await skin()).doc.layers[1]!;
    expect(near(poly.points![0]![0]!, 0.1, 0.003) && near(poly.points![0]![1]!, 0.3, 0.003)).toBe(true);
    const mid = await at(0.25, 0.425); // on the right edge
    await h.page.mouse.dblclick(mid[0], mid[1]);
    await h.nextFrames(1);
    expect((await skin()).doc.layers[1]!.points!.length).toBe(4);
    const p2 = (await handles()).find((x) => x.index === 2)!;
    await h.page.mouse.dblclick(p2.at[0], p2.at[1]);
    await h.nextFrames(1);
    poly = (await skin()).doc.layers[1]!;
    expect(poly.points!.length).toBe(3);
    expect(await h.page.locator('#propRot').isDisabled()).toBe(true);

    // both selected: 4 corner handles scale them together about the opposite corner
    const ids = (await skin()).doc.layers.map((l) => l.id);
    await h.page.click(`.lrow[data-id="${ids[0]}"]`, { modifiers: ['Shift'] });
    expect((await skin()).selection.length).toBe(2);
    hs = await handles();
    expect(hs.map((x) => x.kind).sort()).toEqual(['rotate', 'scale', 'scale', 'scale', 'scale']);
    expect(await h.page.locator('#propW').isDisabled()).toBe(true);
    const before = (await skin()).doc.layers;
    const tl = hs.find((x) => x.corner === 0)!;
    const brc = hs.find((x) => x.corner === 2)!;
    // drag the bottom-right corner away from the top-left one: 1.2 times the size
    await dragPx(brc.at, [tl.at[0] + (brc.at[0] - tl.at[0]) * 1.2, tl.at[1] + (brc.at[1] - tl.at[1]) * 1.2]);
    const after = (await skin()).doc.layers;
    expect(near(after[0]!.box!.w / before[0]!.box!.w, 1.2, 0.02)).toBe(true);
    const span = (l: Shape) => Math.max(...l.points!.map((p) => p[0]!)) - Math.min(...l.points!.map((p) => p[0]!));
    expect(near(span(after[1]!) / span(before[1]!), 1.2, 0.02)).toBe(true);
    // undo puts them back
    await h.page.keyboard.press('Control+z');
    await h.nextFrames(1);
    expect((await skin()).doc.layers[0]!.box).toEqual(before[0]!.box);

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin groups (S2c): G / Shift+G, click selects the group, double-click goes inside, drag rows to reorder and nest, fold, group opacity', async () => {
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        skinSample(u: number, v: number): { color: number[]; metallic: number[]; roughness: number[] };
      };
    };
    type L = { id: string; type: string; opacity: number; open?: boolean; box?: { x: number; y: number }; children?: L[] };
    type Skin = { doc: { layers: L[] }; selection: string[]; undo: number };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const tree = (ls: L[]): unknown[] => ls.map((l) => (l.type === 'group' ? { g: tree(l.children!) } : l.id));
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const sample = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinSample(a!, b!), [u, v]);
    const drag = async ([x0, y0]: [number, number], [x1, y1]: [number, number]) => {
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 6 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    };
    const click = async (u: number, v: number, mods: string[] = []) => {
      const [x, y] = await at(u, v);
      for (const m of mods) await h.page.keyboard.down(m);
      await h.page.mouse.click(x, y);
      for (const m of mods) await h.page.keyboard.up(m);
      await h.nextFrames(1);
    };
    /** a point in a layers-list row: f = 0 top edge .. 1 bottom edge */
    const rowAt = async (id: string, f: number): Promise<[number, number]> => {
      const b = (await h.page.locator(`.lrow[data-id="${id}"]`).boundingBox())!;
      return [b.x + b.width / 2, b.y + b.height * f];
    };

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    // three rectangles a, b, c (c on top)
    for (const [a, b] of [[[0.2, 0.3], [0.3, 0.4]], [[0.35, 0.3], [0.45, 0.4]], [[0.6, 0.6], [0.7, 0.7]]] as const) {
      await h.page.keyboard.press('r');
      await drag(await at(a[0], a[1]), await at(b[0], b[1]));
    }
    let s = await skin();
    const [a, b, c] = s.doc.layers.map((l) => l.id) as [string, string, string];
    expect(await h.page.locator('#layerUngroup').isDisabled()).toBe(true);

    // G groups a and b where b was; the group is selected
    await click(0.25, 0.35);
    await click(0.4, 0.35, ['Shift']);
    await h.page.keyboard.press('g');
    await h.nextFrames(1);
    s = await skin();
    expect(tree(s.doc.layers)).toEqual([{ g: [a, b] }, c]);
    const g = s.doc.layers[0]!.id;
    expect(s.selection).toEqual([g]);
    expect(await h.page.locator(`.lrow[data-id="${g}"] .lname`).innerText()).toContain('(2)');
    // G again on the lone group does nothing (no group in a group, no undo step); the button is off
    const undoG = s.undo;
    await h.page.keyboard.press('g');
    await h.page.keyboard.press('g');
    await h.nextFrames(1);
    s = await skin();
    expect([tree(s.doc.layers), s.undo, s.selection]).toEqual([[{ g: [a, b] }, c], undoG, [g]]);
    expect(await h.page.locator('#layerGroup').isDisabled()).toBe(true);

    // a click on a member selects the group; double-click selects the member; then a click picks a sibling
    await click(0.9, 0.9);
    await click(0.25, 0.35);
    expect((await skin()).selection).toEqual([g]);
    const [ax, ay] = await at(0.25, 0.35);
    await h.page.mouse.dblclick(ax, ay);
    await h.nextFrames(1);
    expect((await skin()).selection).toEqual([a]);
    await click(0.4, 0.35);
    expect((await skin()).selection).toEqual([b]);

    // dragging the group moves both members
    await click(0.9, 0.9);
    await click(0.25, 0.35);
    await drag(await at(0.25, 0.35), await at(0.3, 0.35));
    s = await skin();
    const kids = s.doc.layers[0]!.children!;
    expect(kids.map((k) => Math.round(k.box!.x * 100))).toEqual([30, 45]);

    // group opacity (placement panel): blends the group once over the background; the row shows it
    await h.page.locator('#propOpacity').evaluate((el: HTMLInputElement) => {
      el.value = '50';
      el.dispatchEvent(new Event('input'));
      el.dispatchEvent(new Event('change'));
    });
    await h.nextFrames(1);
    expect((await skin()).doc.layers[0]!.opacity).toBeCloseTo(0.5);
    // expected: the member's fill half over the background (earlier tests may have changed the default fill)
    const d = (await skin()).doc as unknown as { background: { color: string }; layers: Array<{ children: Array<{ material: { color: string } }> }> };
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const fg = rgb(d.layers[0]!.children[0]!.material.color);
    const bg = rgb(d.background.color);
    const px = (await sample(0.3, 0.35)).color;
    expect(px.slice(0, 3).every((x, i) => Math.abs(x - (fg[i]! + bg[i]!) / 2) <= 2), `${px} vs ${fg} over ${bg}`).toBe(true);
    expect(await h.page.locator(`.lrow[data-id="${g}"] .lop`).innerText()).toBe('50%');

    // fold / unfold (not an undo step)
    const undo0 = (await skin()).undo;
    expect(await h.page.locator('.lrow').count()).toBe(4);
    await h.page.click(`.lrow[data-id="${g}"] .ltwist`);
    expect(await h.page.locator('.lrow').count()).toBe(2);
    await h.page.click(`.lrow[data-id="${g}"] .ltwist`);
    expect([await h.page.locator('.lrow').count(), (await skin()).undo]).toEqual([4, undo0]);

    // drag c's row onto the middle of the group's row: into the group (on top)
    await drag(await rowAt(c, 0.5), await rowAt(g, 0.5));
    s = await skin();
    expect(tree(s.doc.layers)).toEqual([{ g: [a, b, c] }]);
    expect(s.undo).toBe(undo0 + 1);
    // drag a's row (inside the group) above the group's row: out, to the top
    await drag(await rowAt(a, 0.5), await rowAt(g, 0.1));
    expect(tree((await skin()).doc.layers)).toEqual([{ g: [b, c] }, a]);
    // a group dropped into its own child is refused (no change, no undo step)
    const undo1 = (await skin()).undo;
    await drag(await rowAt(g, 0.5), await rowAt(c, 0.5));
    s = await skin();
    expect([tree(s.doc.layers), s.undo]).toEqual([[{ g: [b, c] }, a], undo1]);

    // Shift+G ungroups in place; the group's opacity passes to its children; the children are selected
    await h.page.click(`.lrow[data-id="${g}"]`);
    await h.page.keyboard.press('Shift+G');
    await h.nextFrames(1);
    s = await skin();
    expect(tree(s.doc.layers)).toEqual([b, c, a]);
    expect(s.doc.layers.map((l) => l.opacity)).toEqual([0.5, 0.5, 1]);
    expect(s.selection).toEqual([b, c]);
    // the Group button groups them again; undo twice gets the group back
    await h.page.click('#layerGroup');
    expect(tree((await skin()).doc.layers)).toEqual([{ g: [b, c] }, a]);
    await h.page.keyboard.press('Control+z');
    await h.page.keyboard.press('Control+z');
    await h.nextFrames(1);
    expect(tree((await skin()).doc.layers)).toEqual([{ g: [b, c] }, a]);
    expect((await skin()).doc.layers[0]!.id).toBe(g);

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin images (S3): I asks the host for a picture, placed in view with its proportions; own colours or tint; data maps from the fill; resize keeps proportions; open loads pictures', async () => {
    type H = { kind: string; hx?: number; hy?: number; at: [number, number] };
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        skinSample(u: number, v: number): { color: number[]; metallic: number[]; roughness: number[] };
        skinHandles(): H[];
      };
    };
    type Img = { id: string; type: string; file: string; size: number[]; tint: boolean; rotation: number; box: { x: number; y: number; w: number; h: number }; material: { color: string; metallic: number; roughness: number } };
    type Skin = { doc: { layers: Img[]; width: number; height: number; background: { color: string; metallic: number; roughness: number } }; selection: string[]; undo: number; note: string };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const sample = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinSample(a!, b!), [u, v]);
    const handles = () => h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinHandles());
    const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    // a 40x20 PNG: left half opaque white, right half transparent
    const png = Uint8Array.from(
      await h.page.evaluate(async () => {
        const c = document.createElement('canvas');
        c.width = 40;
        c.height = 20;
        const ctx = c.getContext('2d')!;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 20, 20);
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
        return Array.from(new Uint8Array(await blob!.arrayBuffer()));
      }),
    );

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);

    // I (and the Image… button) ask the host for a picture
    let from = h.fromWebview.length;
    await h.page.keyboard.press('i');
    await h.nextFrames(1);
    expect(h.fromWebview.slice(from).map((m) => m.type)).toContain('skin/image');
    from = h.fromWebview.length;
    await h.page.click('#toolImage');
    await h.nextFrames(1);
    expect(h.fromWebview.slice(from).map((m) => m.type)).toContain('skin/image');
    // the host refuses a file: the HUD says why, nothing is added
    await h.send({ type: 'skin/result', action: 'image', ok: false, message: 'notes.txt is not a PNG, JPEG or WebP picture' });
    await h.nextFrames(1);
    expect((await skin()).note).toContain('not a PNG');
    expect((await skin()).doc.layers).toEqual([]);

    // the picture arrives: an image layer in the middle of the view, a fifth of the height, 2:1 like the picture
    await h.send({ type: 'skin/result', action: 'image', ok: true, image: { file: 'logo.png', name: 'logo', bytes: png } });
    await h.nextFrames(3);
    let s = await skin();
    const { width: W, height: H } = s.doc;
    expect(s.doc.layers.length).toBe(1);
    let im = s.doc.layers[0]!;
    expect([im.type, im.file, im.size, im.tint, s.selection]).toEqual(['image', 'logo.png', [40, 20], false, [im.id]]);
    expect(near(im.box.h * H, H / 5, 1) && near(im.box.w * W, (2 * H) / 5, 1)).toBe(true);
    expect(near(im.box.x, 0.5, 0.02) && near(im.box.y, 0.5, 0.02)).toBe(true);
    expect(await h.page.locator('#skinImage').evaluate((el) => el.classList.contains('on'))).toBe(true);
    expect(await h.page.locator('#imgInfo').innerText()).toContain('logo.png · 40×20');

    // the opaque half paints its own white plus the fill's metallic / roughness; the clear half shows the background
    const left = [im.box.x - im.box.w / 4, im.box.y] as const;
    const right = [im.box.x + im.box.w / 4, im.box.y] as const;
    let p = await sample(...left);
    expect(p.color.slice(0, 3)).toEqual([255, 255, 255]);
    expect(near(p.metallic[0]!, Math.round(im.material.metallic * 255), 1) && near(p.roughness[0]!, Math.round(im.material.roughness * 255), 1)).toBe(true);
    p = await sample(...right);
    expect(p.color.slice(0, 3)).toEqual(rgb(s.doc.background.color));

    // tint: the fill colour through the picture's alpha (one undo step)
    const undo0 = s.undo;
    await h.page.locator('#fillColor').evaluate((el: HTMLInputElement) => {
      el.value = '#000714';
      el.dispatchEvent(new Event('input'));
      el.dispatchEvent(new Event('change'));
    });
    await h.page.click('#imgTint');
    await h.nextFrames(1);
    s = await skin();
    expect([s.doc.layers[0]!.tint, s.undo]).toEqual([true, undo0 + 2]);
    expect((await sample(...left)).color.slice(0, 3)).toEqual([0, 7, 20]);
    expect((await sample(...right)).color.slice(0, 3)).toEqual(rgb(s.doc.background.color));

    // a click on the picture's box selects it; a corner handle keeps its proportions (Shift frees them)
    await h.page.keyboard.press('Escape');
    const [lx, ly] = await at(...right);
    await h.page.mouse.click(lx, ly);
    await h.nextFrames(1);
    expect((await skin()).selection).toEqual([im.id]);
    const hs = await handles();
    expect(hs.map((x) => x.kind).sort()).toEqual([...Array(8).fill('resize'), 'rotate']);
    const br = hs.find((x) => x.hx === 1 && x.hy === 1)!;
    await h.page.mouse.move(...br.at);
    await h.page.mouse.down();
    await h.page.mouse.move(br.at[0] + 60, br.at[1] + 5, { steps: 4 });
    await h.page.mouse.up();
    await h.nextFrames(1);
    im = (await skin()).doc.layers[0]!;
    expect(near((im.box.w * W) / (im.box.h * H), 2, 0.01)).toBe(true);
    // stretch with the placement panel, then Reset proportions puts 2:1 back (height kept)
    await h.page.locator('#propW').evaluate((el: HTMLInputElement) => {
      el.value = '100';
      el.dispatchEvent(new Event('change'));
    });
    expect(near((await skin()).doc.layers[0]!.box.w * W, 100, 0.01)).toBe(true);
    expect(await h.page.locator('#propRot').isDisabled()).toBe(false);
    await h.page.click('#imgAspect');
    im = (await skin()).doc.layers[0]!;
    expect(near((im.box.w * W) / (im.box.h * H), 2, 1e-6)).toBe(true);

    // save sends the layer; the host stores the picture next to the project
    from = h.fromWebview.length;
    await h.page.click('#skinSave');
    await h.nextFrames(1);
    const save = h.fromWebview.slice(from).find((m) => m.type === 'skin/save') as { doc: { layers: Img[] } } | undefined;
    expect(save?.doc.layers[0]).toMatchObject({ type: 'image', file: 'logo.png', tint: true });
    await h.send({ type: 'skin/result', action: 'save', ok: true, path: 'C:/mods/x/skins/logo_test.skin.json', doc: { ...(save!.doc as object), name: 'logo_test' } as never });

    // open: without its picture the layer draws nothing and says so; with it, it draws again
    const doc = { ...(await skin()).doc, name: 'logo_test' };
    await h.send({ type: 'skin/result', action: 'open', ok: true, path: 'C:/mods/x/skins/logo_test.skin.json', doc: doc as never, images: [], missing: ['logo.png'], message: 'pictures not found in images/: logo.png' });
    await h.nextFrames(2);
    expect((await sample(...left)).color.slice(0, 3)).toEqual(rgb(doc.background.color));
    await h.page.click(`.lrow[data-id="${im.id}"]`);
    expect(await h.page.locator('#imgInfo').innerText()).toContain('picture missing');
    await h.send({ type: 'skin/result', action: 'open', ok: true, path: 'C:/mods/x/skins/logo_test.skin.json', doc: doc as never, images: [{ file: 'logo.png', bytes: png }] });
    await h.nextFrames(3);
    const l2 = [im.box.x - im.box.w / 4, im.box.y] as const;
    expect((await sample(...l2)).color.slice(0, 3)).toEqual([0, 7, 20]);

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin paste: Ctrl+V with a picture on the clipboard sends it to the host and places it; no picture says so; a text field keeps its paste', async () => {
    type V = { __beamngViewer: { setMode(m: string): void } };
    type Skin = { doc: { layers: Array<{ type: string; file: string }> }; note: string };
    type Paste = { type: 'skin/pasteImage'; name: string; bytes: Uint8Array };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    /** fire a paste event like VS Code's paste command does: on the focused element, with the clipboard's files */
    const paste = async (file: { name: string; type: string } | undefined, selector?: string) => {
      await h.page.evaluate(
        async ([f, sel]) => {
          const dt = new DataTransfer();
          if (f) {
            const c = document.createElement('canvas');
            c.width = 30;
            c.height = 10;
            c.getContext('2d')!.fillRect(0, 0, 30, 10);
            const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
            dt.items.add(new File([blob!], f.name, { type: f.type }));
          } else dt.setData('text/plain', 'hello');
          const target = sel ? document.querySelector<HTMLElement>(sel)! : document.body;
          target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        },
        [file, selector] as const,
      );
      await h.nextFrames(2);
    };
    const pastes = (from: number) => h.fromWebview.slice(from).filter((m) => m.type === 'skin/pasteImage') as unknown as Paste[];

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.nextFrames(1);

    // text only: nothing is sent, the HUD says how to copy a picture
    let from = h.fromWebview.length;
    await paste(undefined);
    expect(pastes(from)).toEqual([]);
    expect((await skin()).note).toContain('no picture');

    // a clipboard picture (browsers call it image.png) goes to the host as pasted.png
    from = h.fromWebview.length;
    await paste({ name: 'image.png', type: 'image/png' });
    let sent = pastes(from);
    expect(sent.map((m) => m.name)).toEqual(['pasted.png']);
    expect(Object.values(sent[0]!.bytes).length).toBeGreaterThan(50);
    // a file pasted from Explorer keeps its name
    from = h.fromWebview.length;
    await paste({ name: 'POLITI.png', type: 'image/png' });
    expect(pastes(from).map((m) => m.name)).toEqual(['POLITI.png']);

    // the host's answer places it like a picked file
    await h.send({ type: 'skin/result', action: 'image', ok: true, image: { file: 'pasted.png', name: 'pasted', bytes: Uint8Array.from(Object.values(sent[0]!.bytes)) } });
    await h.nextFrames(3);
    expect((await skin()).doc.layers.map((l) => [l.type, l.file])).toEqual([['image', 'pasted.png']]);

    // pasting into a text field is left to the field
    from = h.fromWebview.length;
    await paste({ name: 'image.png', type: 'image/png' }, '#propX');
    expect(pastes(from)).toEqual([]);

    // outside Skin mode a paste does nothing
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    from = h.fromWebview.length;
    await paste({ name: 'image.png', type: 'image/png' });
    expect(pastes(from)).toEqual([]);
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin copy / cut / paste of layers: Ctrl+A, the clipboard JSON, paste above the selection, pictures go to the host and come back renamed', async () => {
    type V = { __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number] } };
    type L = { id: string; type: string; file?: string; children?: L[] };
    type Skin = { doc: { layers: L[] }; selection: string[]; note: string; undo: number };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    /** fire copy / cut like VS Code's clipboard commands do; returns what the page put on the clipboard */
    const copy = (kind: 'copy' | 'cut') =>
      h.page.evaluate((k) => {
        const dt = new DataTransfer();
        document.body.dispatchEvent(new ClipboardEvent(k, { clipboardData: dt, bubbles: true, cancelable: true }));
        return dt.getData('text/plain');
      }, kind);
    const paste = async (text: string) => {
      await h.page.evaluate((t) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', t);
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, text);
      await h.nextFrames(2);
    };
    const drag = async (a: [number, number], b: [number, number]) => {
      const [x0, y0] = await at(...a);
      const [x1, y1] = await at(...b);
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 4 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    };
    const png = Uint8Array.from(
      await h.page.evaluate(async () => {
        const c = document.createElement('canvas');
        c.width = 8;
        c.height = 4;
        c.getContext('2d')!.fillRect(0, 0, 8, 4);
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
        return Array.from(new Uint8Array(await blob!.arrayBuffer()));
      }),
    );

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    // two rectangles and an image
    await h.page.keyboard.press('r');
    await drag([0.2, 0.2], [0.3, 0.3]);
    await h.page.keyboard.press('r');
    await drag([0.4, 0.2], [0.5, 0.3]);
    await h.send({ type: 'skin/result', action: 'image', ok: true, image: { file: 'logo.png', name: 'logo', bytes: png } });
    await h.nextFrames(3);
    let s = await skin();
    const [a, b, img] = s.doc.layers.map((l) => l.id) as [string, string, string];

    // nothing selected: copy leaves the clipboard alone
    await h.page.keyboard.press('Escape');
    expect(await copy('copy')).toBe('');

    // Ctrl+A selects all; the debug message does the same (VS Code tests)
    await h.page.keyboard.press('Control+a');
    expect((await skin()).selection).toEqual([a, b, img]);
    await h.page.keyboard.press('Escape');
    await h.send({ type: 'debug/skinSelectAll' });
    await h.nextFrames(1);
    expect((await skin()).selection).toEqual([a, b, img]);

    // copy a alone: JSON text with the layer; paste puts a copy right above it, selected
    await h.page.click(`.lrow[data-id="${a}"]`);
    const textA = await copy('copy');
    expect(JSON.parse(textA)).toMatchObject({ 'beamng-skin-layers': 1, layers: [{ id: a, type: 'shape' }], images: {} });
    expect((await skin()).note).toContain('Copied 1 layer');
    let from = h.fromWebview.length;
    await paste(textA);
    s = await skin();
    expect(s.doc.layers.length).toBe(4);
    const pastedA = s.doc.layers[1]!.id;
    expect([s.doc.layers[0]!.id, s.doc.layers[2]!.id, s.selection]).toEqual([a, b, [pastedA]]);
    expect(pastedA).not.toBe(a);
    expect(h.fromWebview.slice(from).some((m) => m.type === 'skin/pasteImages')).toBe(false); // no pictures: no host round trip

    // cut b: gone, one undo step; paste brings it back on top
    await h.page.click(`.lrow[data-id="${b}"]`);
    const undo0 = (await skin()).undo;
    const textB = await copy('cut');
    s = await skin();
    expect(s.doc.layers.map((l) => l.id)).not.toContain(b);
    expect(s.undo).toBe(undo0 + 1);
    await h.page.keyboard.press('Escape');
    await paste(textB);
    s = await skin();
    expect(s.doc.layers.length).toBe(4);
    expect(s.doc.layers[3]!.type).toBe('shape');

    // the image layer carries its picture; the host stores it and answers with the name it got
    await h.page.click(`.lrow[data-id="${img}"]`);
    const textI = await copy('copy');
    const clip = JSON.parse(textI) as { images: Record<string, string> };
    expect(Object.keys(clip.images)).toEqual(['logo.png']);
    from = h.fromWebview.length;
    await paste(textI);
    const req = h.fromWebview.slice(from).find((m) => m.type === 'skin/pasteImages') as unknown as { images: Array<{ file: string; bytes: Uint8Array }> };
    expect(req.images.map((i) => [i.file, Object.values(i.bytes).length])).toEqual([['logo.png', png.length]]);
    expect((await skin()).doc.layers.length).toBe(4); // waits for the host
    await h.send({ type: 'skin/result', action: 'pasteLayers', ok: true, renamed: { 'logo.png': 'logo_2.png' } });
    await h.nextFrames(3);
    s = await skin();
    expect(s.doc.layers.length).toBe(5);
    const pastedImg = s.doc.layers.find((l) => s.selection.includes(l.id))!;
    expect([pastedImg.type, pastedImg.file]).toEqual(['image', 'logo_2.png']);

    // a text field keeps its own copy
    await h.page.click(`.lrow[data-id="${a}"]`);
    expect(
      await h.page.evaluate(() => {
        const dt = new DataTransfer();
        document.querySelector('#propX')!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
        return dt.getData('text/plain');
      }),
    ).toBe('');

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin patterns (S4a): a built-in tile anchored at the image corner mixes fill and pattern material in all maps; a pasted picture tile, stretched or not', async () => {
    type V = { __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number]; skinSample(u: number, v: number): { color: number[]; metallic: number[]; roughness: number[] } } };
    type Pat = { tile: string; size: number; normalize: boolean; to: { color: string; metallic: number } };
    type Skin = { doc: { width: number; height: number; layers: Array<{ material: { color: string; pattern?: Pat } }> }; undo: number; note: string };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const sample = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinSample(a!, b!), [u, v]);
    const set = async (id: string, value: string | boolean, events = ['input', 'change']) => {
      await h.page.locator(`#${id}`).evaluate(
        (el: HTMLInputElement, [v, ev]) => {
          if (typeof v === 'boolean') el.checked = v;
          else el.value = v as string;
          for (const e of ev as string[]) el.dispatchEvent(new Event(e));
        },
        [value, events] as const,
      );
      await h.nextFrames(1);
    };

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    // fill for new shapes: navy, then a big rectangle over the top-left corner
    await set('fillColor', '#000714');
    await set('fillMetal', '8');
    await set('fillRough', '48');
    expect(await h.page.locator('#patternProps').evaluate((el) => el.classList.contains('on'))).toBe(false);
    await h.page.keyboard.press('r');
    // start inside the image (its corner is under the tool strip) and end past the corner (pointer capture)
    const [x0, y0] = await at(0.3, 0.5);
    const [x1, y1] = await at(-0.01, -0.02);
    await h.page.mouse.move(x0, y0);
    await h.page.mouse.down();
    await h.page.mouse.move(x1, y1, { steps: 4 });
    await h.page.mouse.up();
    await h.nextFrames(1);
    const { width: W, height: H } = (await skin()).doc;

    // pattern "lines" (8 px tile: value 1 where (x + y) % 8 < 3), 400 export px wide, pattern material red / metal 100
    const undo0 = (await skin()).undo;
    await set('fillPattern', 'builtin:lines', ['change']);
    expect((await skin()).undo).toBe(undo0 + 1);
    expect(await h.page.locator('#patternProps').evaluate((el) => el.classList.contains('on'))).toBe(true);
    await set('patSize', '400');
    await set('patColor', '#ff0000');
    await set('patMetal', '100');
    await set('patRough', '0');
    let pat = (await skin()).doc.layers[0]!.material.pattern!;
    expect([pat.tile, pat.size, pat.to.color, pat.to.metallic]).toEqual(['builtin:lines', 400, '#ff0000', 1]);
    // tile pixel (tx, ty) covers export pixels [tx, tx + 1) * 50: sample in the middle of it
    const tileUv = (tx: number, ty: number) => [((tx + 0.5) * 50) / W, ((ty + 0.5) * 50) / H] as const;
    let p = await sample(...tileUv(1, 0)); // (1 + 0) % 8 = 1 < 3: pattern material
    expect([p.color.slice(0, 3), p.metallic[0], p.roughness[0]]).toEqual([[255, 0, 0], 255, 0]);
    p = await sample(...tileUv(5, 1)); // (5 + 1) % 8 = 6: the fill
    expect([p.color.slice(0, 3), p.metallic[0], p.roughness[0]]).toEqual([[0, 7, 20], 20, 122]);
    p = await sample(...tileUv(9, 0)); // the next tile repeats: (9 % 8 + 0) = 1
    expect(p.color.slice(0, 3)).toEqual([255, 0, 0]);

    // a picture tile through paste: 2x1, black | grey 128
    const tilePng = Uint8Array.from(
      await h.page.evaluate(async () => {
        const c = document.createElement('canvas');
        c.width = 2;
        c.height = 1;
        const ctx = c.getContext('2d')!;
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, 1, 1);
        ctx.fillStyle = '#808080';
        ctx.fillRect(1, 0, 1, 1);
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
        return Array.from(new Uint8Array(await blob!.arrayBuffer()));
      }),
    );
    await set('fillPattern', 'paste', ['change']);
    expect((await skin()).note).toContain('Ctrl+V');
    expect((await skin()).doc.layers[0]!.material.pattern!.tile).toBe('builtin:lines'); // unchanged until the picture arrives
    const from = h.fromWebview.length;
    await h.page.evaluate(async (bytes) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(bytes)], 'image.png', { type: 'image/png' }));
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, Array.from(tilePng));
    await h.nextFrames(2);
    const req = h.fromWebview.slice(from).find((m) => m.type === 'skin/pasteImage') as unknown as { purpose: string; name: string };
    expect([req.purpose, req.name]).toEqual(['pattern', 'pasted.png']);
    await h.send({ type: 'skin/result', action: 'image', ok: true, purpose: 'pattern', image: { file: 'tile.png', name: 'tile', bytes: tilePng } });
    await h.nextFrames(3);
    let s = await skin();
    expect(s.doc.layers.length).toBe(1); // no image layer: it became the tile
    pat = s.doc.layers[0]!.material.pattern!;
    expect([pat.tile, pat.normalize]).toEqual(['tile.png', true]);
    expect(await h.page.locator('#fillPattern').inputValue()).toBe('tile.png');
    // 400 px wide tile of 2 pixels: [0, 200) = black, [200, 400) = grey; stretched: grey -> full pattern material
    await set('patMetal', '100');
    p = await sample(100 / W, 100 / H);
    expect(p.metallic[0]).toBe(20);
    p = await sample(300 / W, 100 / H);
    expect(p.metallic[0]).toBe(255);
    // not stretched: grey 128 is about half way between 20 and 255
    await set('patNorm', false, ['change']);
    p = await sample(300 / W, 100 / H);
    expect(Math.abs(p.metallic[0]! - Math.round(20 + (255 - 20) * (128 / 255)))).toBeLessThanOrEqual(2);
    // "none" removes the pattern
    await set('fillPattern', '', ['change']);
    s = await skin();
    expect(s.doc.layers[0]!.material.pattern).toBeUndefined();
    expect((await sample(300 / W, 100 / H)).metallic[0]).toBe(20);

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin fades (S4b): Fade on a shape and a group masks it along a line with stops; handles move the ends; flip; undo', async () => {
    type H = { kind: string; end?: number; at: [number, number] };
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        skinSample(u: number, v: number): { color: number[] };
        skinHandles(): H[];
      };
    };
    type Fade = { from: number[]; to: number[]; stops: number[][] };
    type L = { id: string; type: string; fade?: Fade; box?: { x: number; y: number; w: number; h: number } };
    type Skin = { doc: { layers: L[]; background: { color: string } }; undo: number };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const sample = async (u: number, v: number) => (await h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinSample(a!, b!), [u, v])).color;
    const handles = () => h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinHandles());
    const drag = async ([x0, y0]: [number, number], [x1, y1]: [number, number]) => {
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 4 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    };
    const setStops = async (text: string) => {
      await h.page.locator('#fadeStops').evaluate((el: HTMLInputElement, t) => {
        el.value = t;
        el.dispatchEvent(new Event('change'));
      }, text);
      await h.nextFrames(1);
    };

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    await h.page.locator('#fillColor').evaluate((el: HTMLInputElement) => {
      el.value = '#000000';
      el.dispatchEvent(new Event('input'));
      el.dispatchEvent(new Event('change'));
    });
    const bg = (await skin()).doc.background.color;
    const bgR = parseInt(bg.slice(1, 3), 16);
    // a black rectangle 0.2..0.6 x 0.3..0.5
    await h.page.keyboard.press('r');
    await drag(await at(0.2, 0.3), await at(0.6, 0.5));
    expect(await h.page.locator('#skinFade').evaluate((el) => el.classList.contains('on'))).toBe(true);
    expect(await h.page.isChecked('#fadeOn')).toBe(false);

    // Fade on: opaque at 15 % across, gone at 85 %, linear between (default stops 0:100 100:0)
    const undo0 = (await skin()).undo;
    await h.page.click('#fadeOn');
    await h.nextFrames(1);
    let s = await skin();
    let f = s.doc.layers[0]!.fade!;
    expect(s.undo).toBe(undo0 + 1);
    expect([f.from[0]!, f.to[0]!].map((x) => Math.round(x * 100))).toEqual([26, 54]);
    expect(f.stops).toEqual([[0, 1], [1, 0]]);
    const r = (u: number) => sample(u, 0.4).then((c) => c[0]!);
    expect(await r(0.22)).toBe(0); // before the start: opaque black
    expect(await r(0.58)).toBe(bgR); // past the end: gone
    expect(Math.abs((await r(0.4)) - bgR / 2)).toBeLessThanOrEqual(4); // half way
    // two orange handles, filled one at the start
    const hs = (await handles()).filter((x) => x.kind === 'fade');
    expect(hs.map((x) => x.end)).toEqual([0, 1]);

    // stops: hold full opacity to 50 %, then down to 0
    await setStops('0:100 50:100 100:0');
    expect((await skin()).doc.layers[0]!.fade!.stops).toEqual([[0, 1], [0.5, 1], [1, 0]]);
    expect(await r(0.37)).toBe(0); // 40 % along: still full
    // unreadable stops are marked and change nothing
    const undo1 = (await skin()).undo;
    await setStops('nonsense');
    expect(await h.page.locator('#fadeStops').evaluate((el) => el.classList.contains('bad'))).toBe(true);
    expect((await skin()).undo).toBe(undo1);

    // drag the end handle further right: the fade stretches
    const end = (await handles()).find((x) => x.kind === 'fade' && x.end === 1)!;
    await drag(end.at, await at(0.6, 0.4));
    f = (await skin()).doc.layers[0]!.fade!;
    expect(Math.abs(f.to[0]! - 0.6)).toBeLessThan(0.005);
    // moving the shape moves its fade
    await h.page.keyboard.press('ArrowRight');
    expect((await skin()).doc.layers[0]!.fade!.to[0]).toBeGreaterThan(f.to[0]!);

    // flip: transparent on the left, opaque on the right
    await h.page.click('#fadeFlip');
    await h.nextFrames(1);
    expect(await r(0.22)).toBe(bgR);

    // a group with a fade masks its children once (two touching rectangles fade as one)
    await h.page.click('#fadeOn'); // off
    expect((await skin()).doc.layers[0]!.fade).toBeUndefined();
    await h.page.keyboard.press('r');
    await drag(await at(0.6, 0.3), await at(0.8, 0.5));
    await h.page.keyboard.press('Control+a');
    await h.page.keyboard.press('g');
    await h.nextFrames(1);
    await h.page.click('#fadeOn');
    await h.nextFrames(1);
    s = await skin();
    expect(s.doc.layers.length).toBe(1);
    expect(s.doc.layers[0]!.type).toBe('group');
    expect(s.doc.layers[0]!.fade).toBeDefined();
    // group bounds 0.2..0.8: fade from 0.29 to 0.71; the right rectangle fades out across it, the left stays dark
    expect(await r(0.25)).toBeLessThanOrEqual(2);
    expect(await r(0.78)).toBe(bgR);

    // undo takes the group fade off again
    await h.page.keyboard.press('Control+z');
    await h.nextFrames(1);
    expect((await skin()).doc.layers[0]!.fade).toBeUndefined();

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin repeat (S4c): copies along a step, typed count / step, the teal handle sets the spacing, a click on a copy selects it, a fade covers the row', async () => {
    type H = { kind: string; at: [number, number] };
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        skinSample(u: number, v: number): { color: number[] };
        skinHandles(): H[];
      };
    };
    type L = { id: string; repeat?: { count: number; step: number[] }; fade?: { from: number[]; to: number[] }; box?: { x: number; y: number; w: number; h: number } };
    type Skin = { doc: { layers: L[]; width: number; height: number; background: { color: string } }; selection: string[]; undo: number };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const red = async (u: number, v: number) => (await h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinSample(a!, b!), [u, v])).color[0]!;
    const handles = () => h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinHandles());
    const drag = async ([x0, y0]: [number, number], [x1, y1]: [number, number]) => {
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 4 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    };
    const set = async (id: string, value: string) => {
      await h.page.locator(`#${id}`).evaluate((el: HTMLInputElement, v) => {
        el.value = v;
        el.dispatchEvent(new Event('change'));
      }, value);
      await h.nextFrames(1);
    };

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    await h.page.locator('#fillColor').evaluate((el: HTMLInputElement) => {
      el.value = '#000000';
      el.dispatchEvent(new Event('input'));
      el.dispatchEvent(new Event('change'));
    });
    const bgR = parseInt((await skin()).doc.background.color.slice(1, 3), 16);
    // a small black rectangle 0.10..0.12 x 0.4..0.5
    await h.page.keyboard.press('r');
    await drag(await at(0.1, 0.4), await at(0.12, 0.5));
    expect(await h.page.isDisabled('#repCount')).toBe(true);

    // Repeat on: 5 copies, 1.5 widths apart (0.03 in u): 0.10, 0.13, 0.16, 0.19, 0.22 (each 0.02 wide)
    await h.page.click('#repOn');
    await h.nextFrames(1);
    let l = (await skin()).doc.layers[0]!;
    expect(l.repeat!.count).toBe(5);
    expect(l.repeat!.step[0]).toBeCloseTo(0.03, 3);
    expect(await red(0.2, 0.45)).toBe(0); // inside copy 4 (0.19..0.21)
    expect(await red(0.215, 0.45)).toBe(bgR); // the gap between copies 4 and 5
    expect(await red(0.29, 0.45)).toBe(bgR); // past copy 5 (ends at 0.24)

    // typed: 10 copies, step 0.05 of the width in export pixels
    const { width: W } = (await skin()).doc;
    await set('repCount', '10');
    await set('repX', String(0.05 * W));
    l = (await skin()).doc.layers[0]!;
    expect([l.repeat!.count, Math.round(l.repeat!.step[0]! * 1000)]).toEqual([10, 50]);
    expect(await red(0.56, 0.45)).toBe(0); // copy 10: 0.55..0.57

    // a click on a copy selects the layer
    await h.page.keyboard.press('Escape');
    const [cx, cy] = await at(0.36, 0.45); // copy 6
    await h.page.mouse.click(cx, cy);
    await h.nextFrames(1);
    expect((await skin()).selection).toEqual([l.id]);

    // the teal handle sits on the second copy; dragging it sets the step
    const rh = (await handles()).find((x) => x.kind === 'repeat')!;
    const [ex, ey] = await at(0.11 + 0.05, 0.45);
    expect(Math.hypot(rh.at[0] - ex, rh.at[1] - ey)).toBeLessThan(3);
    await drag(rh.at, await at(0.11 + 0.04, 0.45));
    l = (await skin()).doc.layers[0]!;
    expect(l.repeat!.step[0]).toBeCloseTo(0.04, 2);

    // a fade on the repeated layer spans all copies: the first stays dark, the last is gone
    await h.page.click('#fadeOn');
    await h.nextFrames(1);
    l = (await skin()).doc.layers[0]!;
    expect(l.fade!.to[0]! - l.fade!.from[0]!).toBeGreaterThan(0.25); // the row, not one copy
    expect(await red(0.11, 0.45)).toBeLessThanOrEqual(2);
    expect(await red(0.11 + 9 * 0.04, 0.45)).toBe(bgR);

    // Repeat off: one shape again
    await h.page.click('#repOn');
    await h.nextFrames(1);
    expect((await skin()).doc.layers[0]!.repeat).toBeUndefined();
    expect(await red(0.15, 0.45)).toBe(bgR);

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin on the car (S5): a click on a layer selects it, a drag moves it along the body without turning the camera; elsewhere the camera turns', async () => {
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        worldScreen(p: [number, number, number]): [number, number];
        focus(p: number[], from: number[], dist: number): void;
      };
    };
    type L = { id: string; box: { x: number; y: number; w: number; h: number } };
    type Skin = { doc: { layers: L[] }; selection: string[]; undo: number; locate: { uv?: [number, number] } };
    type St = { skin: Skin; camera: number[] };
    const state = async () => (await h.state()) as unknown as St;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const world = (p: [number, number, number]) => h.page.evaluate((q) => (window as unknown as V).__beamngViewer.worldScreen(q), p);
    const dragPx = async ([x0, y0]: [number, number], [x1, y1]: [number, number]) => {
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 8 });
      await h.nextFrames(2);
      await h.page.mouse.up();
      await h.nextFrames(2);
    };
    /** the skin UV on the car at a screen point (Ctrl+click = locate) */
    const uvAt = async (x: number, y: number) => {
      await h.page.keyboard.down('Control');
      await h.page.mouse.click(x, y);
      await h.page.keyboard.up('Control');
      await h.nextFrames(1);
      return (await state()).skin.locate.uv!;
    };

    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    // look at the skinned cube (1, 1, 0) from outside the fixture
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([1, 1, 0], [1, 1, 0.6], 2));
    await h.nextFrames(2);
    const centre = await world([1, 1, 0]);
    const uv0 = await uvAt(...centre);
    await h.page.keyboard.press('Escape'); // clear the locate marker
    // a rectangle around that spot on the flat skin
    await h.page.keyboard.press('r');
    await dragPx(await at(uv0[0] - 0.06, uv0[1] - 0.06), await at(uv0[0] + 0.06, uv0[1] + 0.06));
    let s = (await state()).skin;
    const id = s.doc.layers[0]!.id;
    const box0 = s.doc.layers[0]!.box;
    await h.page.keyboard.press('Escape');
    expect((await state()).skin.selection).toEqual([]);

    // a click on the car where the rectangle shows selects it
    await h.page.mouse.click(...centre);
    await h.nextFrames(1);
    expect((await state()).skin.selection).toEqual([id]);

    // drag it on the car: it moves by the skin UV difference under the pointer; the camera stays
    const cam0 = (await state()).camera;
    const undo0 = (await state()).skin.undo;
    const target: [number, number] = [centre[0] + 25, centre[1] + 10];
    const uvT = await (async () => {
      const u = await uvAt(...target);
      await h.page.keyboard.press('Escape');
      await h.page.mouse.click(...centre); // select it again (Esc cleared the marker only)
      await h.nextFrames(1);
      return u;
    })();
    expect((await state()).skin.selection).toEqual([id]);
    await dragPx(centre, target);
    s = (await state()).skin;
    const box1 = s.doc.layers[0]!.box;
    expect(Math.abs(box1.x - box0.x - (uvT[0] - uv0[0]))).toBeLessThan(0.01);
    expect(Math.abs(box1.y - box0.y - (uvT[1] - uv0[1]))).toBeLessThan(0.01);
    expect(Math.hypot(box1.x - box0.x, box1.y - box0.y)).toBeGreaterThan(0.005);
    expect((await state()).camera).toEqual(cam0);
    expect(s.undo).toBe(undo0 + 1);
    await h.page.keyboard.press('Control+z');
    await h.nextFrames(1);
    expect((await state()).skin.doc.layers[0]!.box).toEqual(box0);

    // a click on the car away from the layer (the plain cube has no skin) clears the selection
    const plain = await world([0, 0, 0]);
    await h.page.mouse.click(...plain);
    await h.nextFrames(1);
    expect((await state()).skin.selection).toEqual([]);
    // a drag starting off the layer turns the camera, the layer stays
    await dragPx([plain[0] + 40, plain[1] + 40], [plain[0] + 120, plain[1] + 60]);
    s = (await state()).skin;
    expect((await state()).camera).not.toEqual(cam0);
    expect(s.doc.layers[0]!.box).toEqual(box0);

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin layer style (U2): the style pane under the list shows the selection without moving the list; folds and resizes; effect lines; Background row; groups; section folds; pattern switch; right-click is a menu only', async () => {
    type V = { __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number] } };
    type L = { id: string; type: string; visible: boolean; fade?: unknown; repeat?: unknown; material?: { pattern?: { tile: string } }; children?: L[] };
    type Skin = { doc: { layers: L[]; background: { color: string } }; selection: string[] };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const drag = async ([x0, y0]: [number, number], [x1, y1]: [number, number]) => {
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 6 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    };
    /** the ids/classes of the list's children in order */
    const listOrder = () =>
      h.page.evaluate(() =>
        [...document.getElementById('layerList')!.children]
          .filter((e) => (e as HTMLElement).offsetParent !== null)
          .map((e) => (e.classList.contains('fxl') ? `fx:${(e as HTMLElement).dataset.sec}` : ((e as HTMLElement).dataset.id ?? e.className))),
      );
    /** the pane shows a style: not folded, and something is selected */
    const cardOn = () => h.page.locator('#styleCard').evaluate((el) => !el.classList.contains('closed') && !el.classList.contains('none'));
    const folded = () => h.page.locator('#styleCard').evaluate((el) => el.classList.contains('closed'));
    const rowY = async (sel: string) => (await h.page.locator(sel).boundingBox())!.y;
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    // the HUD is one short status line unless Info is on
    expect(await h.page.locator('#hud').innerText()).not.toContain('Flat view:');
    // empty project: only the Background row; the pane says nothing is selected
    expect(await listOrder()).toEqual(['muted', 'background']);
    expect(await cardOn()).toBe(false);
    expect(await h.page.locator('#styleNote').innerText()).toContain('Nothing selected');
    // two rectangles: the new one is selected and open, its style right under its row
    for (const [a, b] of [[[0.2, 0.3], [0.3, 0.4]], [[0.5, 0.3], [0.6, 0.4]]] as const) {
      await h.page.keyboard.press('r');
      await drag(await at(a[0], a[1]), await at(b[0], b[1]));
    }
    let s = await skin();
    const [a, b] = s.doc.layers.map((l) => l.id) as [string, string];
    expect(s.selection).toEqual([b]);
    expect(await listOrder()).toEqual([b, a, 'background']);
    expect([await cardOn(), await h.page.locator('#styleTitle').innerText()]).toEqual([true, expect.stringContaining('Style of')]);
    // selecting never moves the list (the style is in the pane under it)
    const yBg = await rowY('.lrow-bg');
    await h.page.click(`.lrow[data-id="${a}"]`);
    expect(await rowY('.lrow-bg')).toBe(yBg);
    // the pane header folds the pane (the selection stays); it stays folded for the next selection
    await h.page.click('#styleTitle');
    expect([(await skin()).selection, await folded()]).toEqual([[a], true]);
    expect(await h.page.locator('#styleClose').innerText()).toBe('▴');
    await h.page.click(`.lrow[data-id="${b}"]`);
    expect([await folded(), await h.page.locator('#styleTitle').innerText()]).toEqual([true, expect.stringContaining('Style of')]);
    expect(await h.page.evaluate(() => localStorage.getItem('beamngViewer.stylePane'))).toContain('"closed":true');
    await h.page.click('#styleClose'); // the arrow opens it too
    expect(await cardOn()).toBe(true);
    // the line above the pane resizes it; double-click: the default
    const pane = async () => (await h.page.locator('#styleCard').boundingBox())!.height;
    const h0 = await pane();
    const sp = (await h.page.locator('#paneSplit').boundingBox())!;
    await h.page.mouse.move(sp.x + 50, sp.y + 2);
    await h.page.mouse.down();
    await h.page.mouse.move(sp.x + 50, sp.y - 98, { steps: 4 });
    await h.page.mouse.up();
    expect(Math.round((await pane()) - h0)).toBe(100);
    await h.page.dblclick('#paneSplit');
    expect(await pane()).toBe(h0);
    // effects: fade and repeat on b, then open a: b shows its effect lines under its row
    await h.page.click('#fadeOn');
    await h.page.click('#repOn');
    await h.page.click('#patOn'); // pattern switch: a tile is picked
    s = await skin();
    const lb = s.doc.layers.find((l) => l.id === b)!;
    expect(!!lb.fade && !!lb.repeat).toBe(true);
    expect(lb.material!.pattern!.tile).toBeTruthy(); // the tile used last (prism film in a fresh page)
    expect(await h.page.locator('#secPattern').evaluate((el) => el.classList.contains('off'))).toBe(false);
    await h.page.click(`.lrow[data-id="${a}"]`);
    expect(await listOrder()).toEqual([b, 'fx:pattern', 'fx:fade', 'fx:repeat', a, 'background']);
    expect(await h.page.locator(`.lrow[data-id="${b}"] .lfx`).count()).toBe(1);
    // fold the Fill section; it stays folded for the next layer; the header switch does not fold
    await h.page.click('#skinProps .sh');
    expect(await h.page.locator('#fillColor').isVisible()).toBe(false);
    // an effect line selects that layer and opens the pane (even a folded one) at that setting
    await h.page.click('#styleTitle');
    await h.page.click(`.fxl[data-id="${b}"][data-sec="repeat"]`);
    expect([(await skin()).selection, await folded()]).toEqual([[b], false]);
    expect(await listOrder()).toEqual([b, 'fx:pattern', 'fx:fade', 'fx:repeat', a, 'background']);
    expect(await h.page.locator('#repCount').isVisible()).toBe(true);
    expect(await h.page.locator('#fillColor').isVisible()).toBe(false);
    await h.page.click('#skinProps .sh');
    expect(await h.page.locator('#fillColor').isVisible()).toBe(true);
    // pattern switch off: no pattern, the section shows only its header
    await h.page.click('#patOn');
    expect((await skin()).doc.layers.find((l) => l.id === b)!.material!.pattern).toBeUndefined();
    expect(await h.page.locator('#fillPattern').isVisible()).toBe(false);

    // right-click: a menu, the row is not selected or opened
    await h.page.click(`.lrow[data-id="${a}"]`, { button: 'right' });
    expect((await skin()).selection).toEqual([b]);
    expect(await h.page.locator('#layerMenu').isVisible()).toBe(true);
    expect(await listOrder()).toEqual([b, 'fx:fade', 'fx:repeat', a, 'background']);
    await h.page.click('#layerMenu [data-item="Hide"]');
    s = await skin();
    expect(s.doc.layers.find((l) => l.id === a)!.visible).toBe(false);
    expect(s.selection).toEqual([b]);
    expect(await h.page.locator('#layerMenu').isVisible()).toBe(false);
    // Esc closes the menu; Delete from the menu keeps the old selection
    await h.page.click(`.lrow[data-id="${a}"]`, { button: 'right' });
    await h.page.keyboard.press('Escape');
    expect(await h.page.locator('#layerMenu').isVisible()).toBe(false);
    await h.page.click(`.lrow[data-id="${b}"]`); // Esc cleared the selection
    await h.page.click(`.lrow[data-id="${a}"]`, { button: 'right' });
    await h.page.click('#layerMenu [data-item="Delete"]');
    s = await skin();
    expect(s.doc.layers.map((l) => l.id)).toEqual([b]);
    expect(s.selection).toEqual([b]);

    // Background: an ordinary row; its card holds the background material
    await h.page.click('.lrow-bg');
    expect((await skin()).selection).toEqual([]);
    expect(await listOrder()).toEqual([b, 'fx:fade', 'fx:repeat', 'background']);
    expect(await h.page.locator('#styleTitle').innerText()).toBe('Background');
    expect(await h.page.locator('#skinColor').isVisible()).toBe(true);
    expect(await h.page.locator('#fillColor').isVisible()).toBe(false);
    await h.page.locator('#skinColor').evaluate((el: HTMLInputElement) => {
      el.value = '#00ff00';
      el.dispatchEvent(new Event('input'));
    });
    expect((await skin()).doc.background.color).toBe('#00ff00');
    expect(await h.page.locator('.lrow-bg .lsw').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(0, 255, 0)');
    // selecting a layer closes the Background
    await h.page.click(`.lrow[data-id="${b}"]`);
    expect(await h.page.locator('#styleTitle').innerText()).toContain('Style of');

    // a group: its card says it acts on the set; the card sits under the group row, above its layers
    await h.page.keyboard.press('r');
    await drag(await at(0.2, 0.6), await at(0.3, 0.7));
    await h.page.keyboard.press('Control+a');
    await h.page.keyboard.press('g');
    s = await skin();
    const g = s.doc.layers[0]!;
    expect(g.type).toBe('group');
    expect(s.selection).toEqual([g.id]);
    const [c1, c2] = [g.children![1]!.id, g.children![0]!.id];
    expect(await listOrder()).toEqual([g.id, c1, c2, 'fx:fade', 'fx:repeat', 'background']);
    expect(await h.page.locator('#styleTitle').innerText()).toContain('Style of group');
    expect(await h.page.locator('#styleNote').innerText()).toContain('as one');
    // a layer inside: "in <group>"
    await h.page.click(`.lrow[data-id="${c1}"]`);
    expect(await h.page.locator('#styleTitle').innerText()).toContain(' in ');
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin style and flip (U3): copy / paste / clear style (pane buttons, Ctrl+Alt+C/V, row menu); flip H / V (Shift+H/V, rail, Placement) in place; undo', async () => {
    type V = { __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number] } };
    type L = { id: string; opacity: number; rotation: number; box: { x: number; y: number }; material: { color: string } };
    type Skin = { doc: { layers: L[] }; selection: string[] };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const layer = async (id: string) => (await skin()).doc.layers.find((l) => l.id === id)!;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const drag = async ([x0, y0]: [number, number], [x1, y1]: [number, number]) => {
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 6 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    };
    const setInput = (sel: string, value: string) =>
      h.page.locator(sel).evaluate((el: HTMLInputElement, v) => {
        el.value = v;
        el.dispatchEvent(new Event('input'));
        el.dispatchEvent(new Event('change'));
      }, value);
    const hud = () => h.page.locator('#hud').innerText();
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    for (const [a, b] of [[[0.2, 0.3], [0.3, 0.4]], [[0.5, 0.3], [0.6, 0.4]]] as const) {
      await h.page.keyboard.press('r');
      await drag(await at(a[0], a[1]), await at(b[0], b[1]));
    }
    const [a, b] = (await skin()).doc.layers.map((l) => l.id) as [string, string];
    // b: red, 40 % opacity; Paste is greyed out until a style is copied
    await setInput('#fillColor', '#ff0000');
    await setInput('#propOpacity', '40');
    expect(await h.page.locator('#stylePaste').isDisabled()).toBe(true);
    await h.page.click('#styleCopy');
    expect(await hud()).toContain('Copied the style of');
    expect(await h.page.locator('#styleCard').evaluate((el) => el.classList.contains('closed'))).toBe(false); // the button does not fold the pane
    // a: Ctrl+Alt+V pastes it
    await h.page.click(`.lrow[data-id="${a}"]`);
    expect(await h.page.locator('#stylePaste').isDisabled()).toBe(false);
    await h.page.keyboard.press('Control+Alt+V');
    expect(await layer(a)).toMatchObject({ opacity: 0.4, material: { color: '#ff0000' } });
    expect(await hud()).toContain('Pasted the style');
    // undo takes the paste back
    await h.page.keyboard.press('Control+z');
    expect((await layer(a)).opacity).toBe(1);
    // the row menu: Paste style, then Clear style on the row (the selection stays)
    await h.page.click(`.lrow[data-id="${a}"]`, { button: 'right' });
    await h.page.click('#layerMenu [data-item="Paste style"]');
    expect((await layer(a)).opacity).toBe(0.4);
    await h.page.click(`.lrow[data-id="${b}"]`);
    await h.page.click(`.lrow[data-id="${a}"]`, { button: 'right' });
    await h.page.click('#layerMenu [data-item="Clear style"]');
    expect(await layer(a)).toMatchObject({ opacity: 1, material: { color: '#ff0000' } });
    expect((await skin()).selection).toEqual([b]);
    // Ctrl+Alt+C copies the selected layer (a, now cleared) and the pane button pastes onto b
    await h.page.click(`.lrow[data-id="${a}"]`);
    await h.page.keyboard.press('Control+Alt+C');
    await h.page.click(`.lrow[data-id="${b}"]`);
    await h.page.click('#stylePaste');
    expect((await layer(b)).opacity).toBe(1);

    // flip: turn b by 30°, Shift+H turns it the other way in place; the rail and Placement buttons do the same
    await setInput('#propRot', '30');
    const x0 = (await layer(b)).box.x;
    await h.page.keyboard.press('Shift+H');
    let l = await layer(b);
    expect([(l.rotation * 180) / Math.PI, l.box.x]).toEqual([expect.closeTo(-30, 6), expect.closeTo(x0, 9)]);
    expect(await hud()).toContain('Flipped');
    expect(Number(await h.page.locator('#propRot').inputValue())).toBeCloseTo(-30, 3);
    await h.page.click('#skinFlipV');
    expect(((await layer(b)).rotation * 180) / Math.PI).toBeCloseTo(30, 6);
    await h.page.click('#placeFlipH');
    await h.page.keyboard.press('Shift+V');
    expect(((await layer(b)).rotation * 180) / Math.PI).toBeCloseTo(30, 6);
    // flip from the row menu, then undo
    await h.page.click(`.lrow[data-id="${b}"]`, { button: 'right' });
    await h.page.click('#layerMenu [data-item="Flip horizontal"]');
    expect(((await layer(b)).rotation * 180) / Math.PI).toBeCloseTo(-30, 6);
    await h.page.keyboard.press('Control+z');
    l = await layer(b);
    expect((l.rotation * 180) / Math.PI).toBeCloseTo(30, 6);
    // nothing selected: a note, no change
    await h.page.keyboard.press('Escape');
    await h.page.keyboard.press('Shift+H');
    expect(await hud()).toContain('select a layer first');
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin live quality (U4): the Live list sizes the live skin (low / medium / high / native, capped at the export size); not an edit; remembered', async () => {
    type V = { __beamngViewer: { setMode(m: string): void } };
    type Skin = { doc: { width: number; height: number }; live: { quality: string; size: [number, number] }; dirty: boolean; undo: number };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const pick = async (q: string) => {
      await h.page.selectOption('#skinQuality', q);
      await h.nextFrames(2);
    };
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.nextFrames(2);
    let s = await skin();
    const { width: W, height: H } = s.doc;
    expect(s.live).toEqual({ quality: 'medium', size: [Math.min(2048, W), Math.round((Math.min(2048, W) * H) / W)] });
    // each option shows the size it gives
    expect(await h.page.locator('#skinQuality option[value="low"]').innerText()).toBe(`low · 1024×${Math.round((1024 * H) / W)}`);
    expect(await h.page.locator('#skinQuality option[value="native"]').innerText()).toBe(`native · ${W}×${H}`);
    const undo = s.undo;
    await pick('low');
    s = await skin();
    expect([s.live.size, s.dirty, s.undo]).toEqual([[1024, Math.round((1024 * H) / W)], false, undo]);
    await pick('native');
    expect((await skin()).live.size).toEqual([W, H]);
    // remembered for the next session
    expect(await h.page.evaluate(() => localStorage.getItem('beamngViewer.liveQuality'))).toBe('native');
    // a smaller export size caps it: native follows, high never goes above the export
    await h.page.selectOption('#skinSize', String(Math.min(...(await h.page.locator('#skinSize option').evaluateAll((os) => os.map((o) => Number((o as HTMLOptionElement).value)))))));
    await h.nextFrames(2);
    s = await skin();
    expect(s.live.size).toEqual([s.doc.width, s.doc.height]);
    await pick('high');
    expect((await skin()).live.size[0]).toBe(Math.min(4096, (await skin()).doc.width));
    await pick('medium');
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin mirror (item 6, M1): Shift+M and the row menu mirror through the car (a linked copy right above, selected); a layer has one mirror; a spot far off the car is refused', async () => {
    type V = { __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number] } };
    type Skin = { doc: { layers: Array<{ id: string; name: string; mirror?: { of: string; linked: boolean } }> }; selection: string[]; note: string; undo: number };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    // nothing selected: a note
    await h.page.keyboard.press('Shift+M');
    expect((await skin()).note).toContain('select a layer first');
    // a rectangle inside the fixture's skin triangle (the skinned cube at x = 1; nothing named as its partner, so the
    // mirror takes the nearest skin across the middle: the cube itself)
    await h.page.keyboard.press('r');
    const [x0, y0] = await at(0.3, 0.3);
    const [x1, y1] = await at(0.4, 0.4);
    await h.page.mouse.move(x0, y0);
    await h.page.mouse.down();
    await h.page.mouse.move(x1, y1, { steps: 4 });
    await h.page.mouse.up();
    await h.nextFrames(1);
    let s = await skin();
    const id = s.doc.layers[0]!.id;
    const undo = s.undo;
    await h.page.keyboard.press('Shift+M');
    s = await skin();
    // the fixture's lone cube has no partner: its piece lands on its own nearest face, which may or may not give a
    // placement; either way the outcome is consistent
    let count = 1;
    if (s.note.startsWith('Mirrored')) {
      count = 2;
      const m = s.doc.layers[1]!;
      expect([m.name, m.mirror, s.selection, s.undo]).toEqual([expect.stringContaining('(mirror)'), { of: id, linked: true }, [m.id], undo + 1]);
      // the row menu: the original has a mirror already, so it selects that one
      await h.page.click(`.lrow[data-id="${id}"]`, { button: 'right' });
      await h.page.click('#layerMenu [data-item="Mirror to other side"]');
      s = await skin();
      expect([s.note, s.doc.layers.length, s.selection]).toEqual([expect.stringContaining('has a mirror already'), 2, [m.id]]);
    } else {
      expect(s.note).toContain('Not mirrored');
      expect([s.doc.layers.length, s.undo]).toEqual([1, undo]);
      await h.page.click(`.lrow[data-id="${id}"]`, { button: 'right' });
      await h.page.click('#layerMenu [data-item="Mirror to other side"]');
      expect((await skin()).note).toContain('Not mirrored');
    }
    // a shape far off every part on the skin: refused, nothing added
    await h.page.keyboard.press('Escape');
    await h.page.keyboard.press('r');
    const [f0, g0] = await at(0.85, 0.85);
    const [f1, g1] = await at(0.95, 0.95);
    await h.page.mouse.move(f0, g0);
    await h.page.mouse.down();
    await h.page.mouse.move(f1, g1, { steps: 4 });
    await h.page.mouse.up();
    await h.nextFrames(1);
    await h.page.keyboard.press('Shift+M');
    s = await skin();
    expect([s.note, s.doc.layers.length]).toEqual([expect.stringContaining('no part of the car is near'), count + 1]);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin mirror (item 6, M2): a linked mirror is tagged, locked and follows its original (or says it cannot); unlink frees it; deleting the original keeps the mirror as a layer; undo', async () => {
    type V = { __beamngViewer: { setMode(m: string): void } };
    type L = { id: string; name: string; points?: number[][]; mirror?: { of: string; linked: boolean } };
    type Skin = { doc: { layers: L[] }; selection: string[]; note: string };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const layer = async (id: string) => (await skin()).doc.layers.find((l) => l.id === id);
    const tag = (id: string) => h.page.locator(`.lrow[data-id="${id}"] .mtag`).innerText();
    const mat = { color: '#000714', metallic: 0, roughness: 0.5 };
    const shape = (id: string, name: string, x: number, extra = {}) => ({ id, name, visible: true, locked: false, opacity: 1, type: 'shape', kind: 'polygon', rotation: 0, points: [[x, 0.3], [x + 0.1, 0.3], [x + 0.1, 0.4]], material: mat, ...extra });
    const doc = { version: 1, name: 'mirrors', vehicle: 'car', width: 2048, height: 1024, background: { color: '#ffffff', metallic: 0, roughness: 0.5 }, layers: [shape('a', 'Stripe', 0.3), shape('m', 'Stripe (mirror)', 0.6, { mirror: { of: 'a', linked: true } })] };
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'open', ok: true, doc: doc as never, path: 'C:/x/mirrors.skin.json' });
    await h.nextFrames(1);
    // the list tags both; opening does not redo the mirror (the car may not even be there)
    expect([await tag('a'), await tag('m')]).toEqual(['⇋ mirrored', '⇋ linked']);
    expect((await layer('m'))!.points![0]).toEqual([0.6, 0.3]);
    // the mirror: its Mirror section, the rest of the style greyed out; arrow keys say it is linked and change nothing
    await h.page.click('.lrow[data-id="m"]');
    expect(await h.page.locator('#secMirror').isVisible()).toBe(true);
    expect(await h.page.locator('#mirLinked').isChecked()).toBe(true);
    expect(await h.page.locator('#mirOf').innerText()).toBe('Stripe');
    expect(await h.page.locator('#styleCard').evaluate((el) => el.classList.contains('follows'))).toBe(true);
    await h.page.keyboard.press('ArrowRight');
    expect((await skin()).note).toContain('Linked: Stripe (mirror) follows Stripe');
    expect((await layer('m'))!.points![0]).toEqual([0.6, 0.3]);
    // "Select the original"; the original's section offers the way back
    await h.page.click('#mirGo');
    expect((await skin()).selection).toEqual(['a']);
    expect(await h.page.locator('#mirGo').innerText()).toBe('Select the mirror');
    expect(await h.page.locator('#styleCard').evaluate((el) => el.classList.contains('follows'))).toBe(false);
    // moving the original: the mirror tries to follow; no car here, so it stays and says why
    await h.page.keyboard.press('ArrowRight');
    expect((await layer('a'))!.points![0]![0]).toBeGreaterThan(0.3);
    expect((await layer('m'))!.points![0]).toEqual([0.6, 0.3]);
    expect(await tag('m')).toBe("⚠ can't follow");
    expect((await skin()).note).toContain("can't follow Stripe");
    // unlink: an ordinary layer that moves on its own
    await h.page.click('.lrow[data-id="m"]');
    expect(await h.page.locator('#mirNote').innerText()).toContain("Can't follow");
    await h.page.locator('#mirLinked').uncheck();
    expect((await layer('m'))!.mirror).toEqual({ of: 'a', linked: false });
    expect(await tag('m')).toBe('⇋ own');
    await h.page.keyboard.press('ArrowRight');
    expect((await layer('m'))!.points![0]![0]).toBeGreaterThan(0.6);
    // deleting the original keeps the mirror, without its link; undo brings both back
    await h.page.click('.lrow[data-id="a"]');
    await h.page.keyboard.press('Delete');
    expect((await skin()).doc.layers.map((l) => [l.id, l.mirror])).toEqual([['m', undefined]]);
    await h.page.keyboard.press('Control+z');
    expect((await layer('m'))!.mirror).toEqual({ of: 'a', linked: false });
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin mirror part pairs (item 6, M4): the table lists the skin parts with how they pair; a fix goes to the host and back to automatic', async () => {
    type V = { __beamngViewer: { setMode(m: string): void } };
    type Pairs = { open: boolean; vehicle: Record<string, string>; ms: number };
    const pairs = async () => ((await h.state()) as unknown as { skin: { pairs: Pairs; note: string } }).skin;
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    expect((await pairs()).pairs.open).toBe(false);
    await h.page.click('#skinPairs');
    expect((await pairs()).pairs.open).toBe(true);
    const rows = h.page.locator('#pairsBox tr[data-part]');
    expect(await rows.count()).toBeGreaterThan(0);
    const part = (await rows.first().getAttribute('data-part'))!;
    // the fixture's cube has no side in its name: automatic is by shape, and it lands on some part
    const cells = await rows.first().locator('td').allTextContents();
    expect(cells[2]).toBe('shape');
    expect(cells[3]).not.toBe('');
    await rows.first().hover();
    // fix it to itself: shown at once, sent to the host
    const from = h.fromWebview.length;
    await rows.first().locator('select').selectOption(part);
    let st = await pairs();
    expect(st.pairs.vehicle).toEqual({ [part]: part });
    expect(st.note).toContain('mirrors onto itself');
    const save = h.fromWebview.slice(from).find((x) => x.type === 'skin/savePairs') as unknown as { model: string; pairs: Record<string, string> };
    expect(save.pairs).toEqual({ [part]: part });
    expect(await rows.first().locator('td').nth(2).textContent()).toBe('your fix');
    // the host's copy coming back changes nothing; another vehicle's pairs don't show here
    await h.send({ type: 'skin/pairs', pairs: { [save.model]: { [part]: part }, othercar: { a: 'b' } } });
    expect((await pairs()).pairs.vehicle).toEqual({ [part]: part });
    // all automatic again
    await h.page.click('#pairsReset');
    st = await pairs();
    expect(st.pairs.vehicle).toEqual({});
    const reset = h.fromWebview.slice(from).filter((x) => x.type === 'skin/savePairs').pop() as unknown as { pairs: Record<string, string> };
    expect(reset.pairs).toEqual({});
    await h.page.click('#pairsBox .head button:last-child');
    expect((await pairs()).pairs.open).toBe(false);
  }, 30_000);

  it('Skin draw on one part (item 5): Draw on part makes a group clipped to the clicked part; new shapes go into it; the flat view dims the rest; the clip can be changed or taken off', async () => {
    type V = {
      __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number]; skinMeshClient(mesh: string): number[] | undefined; skinPick(mesh: string, add: boolean): void };
    };
    type L = { id: string; name: string; type: string; clip?: { parts: string[] }; children?: L[] };
    type Skin = { doc: { layers: L[] }; selection: string[]; note: string; clip: { focus?: string; drawGroup?: string; picking?: string }; hiddenUv: { meshes: string[] } };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    let s = await skin();
    const part = s.hiddenUv.meshes[0]!;
    // Esc ends the pick mode without doing anything
    await h.page.click('#skinDrawOnPart');
    expect((await skin()).clip.picking).toBe('draw');
    await h.page.keyboard.press('Escape');
    expect((await skin()).clip.picking).toBeUndefined();
    // pick the part on the flat skin: a new empty clipped group, selected; the flat view focuses on the part
    await h.page.click('#skinDrawOnPart');
    const p = (await h.page.evaluate((m) => (window as unknown as V).__beamngViewer.skinMeshClient(m), part))!;
    await h.page.mouse.click(p[0]!, p[1]!);
    s = await skin();
    expect(s.clip.picking).toBeUndefined();
    expect(s.doc.layers).toHaveLength(1);
    const g = s.doc.layers[0]!;
    expect(g).toMatchObject({ type: 'group', name: `On ${part}`, clip: { parts: [part] } });
    expect(s.selection).toEqual([g.id]);
    expect(s.clip).toMatchObject({ focus: part, drawGroup: g.id });
    expect(s.note).toContain(`Drawing on ${part}`);
    expect(await h.page.locator('#secClip').isVisible()).toBe(true);
    expect(await h.page.locator('#clipParts .clipRow span').allTextContents()).toEqual([part]);
    expect(await h.page.locator('.lrow .ctag').first().textContent()).toBe(`✂ ${part}`);
    // a new rectangle goes into the group, and the next one too (the new shape is selected, inside it); the part's
    // mask is made once, and each change only redraws the new shape's area (not the whole group)
    const made0 = ((await h.state()) as unknown as { skin: { masksMade: number } }).skin.masksMade;
    for (const [a, b] of [[0.3, 0.32], [0.34, 0.36]] as const) {
      // the tool goes back to Select after each shape
      await h.page.keyboard.press('r');
      const [x0, y0] = await at(a, a);
      const [x1, y1] = await at(b, b);
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 3 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    }
    s = await skin();
    expect(s.doc.layers).toHaveLength(1);
    expect(s.doc.layers[0]!.children).toHaveLength(2);
    expect(s.clip.focus).toBe(part);
    const st2 = ((await h.state()) as unknown as { skin: { masksMade: number; upload: { kind: string; rect?: number[] }; live: { size: number[] } } }).skin;
    expect(st2.masksMade - made0).toBeLessThanOrEqual(1);
    expect(st2.upload.kind).toBe('partial');
    const r = st2.upload.rect!;
    expect((r[2]! - r[0]!) * (r[3]! - r[1]!)).toBeLessThan(st2.live.size[0]! * st2.live.size[1]! * 0.05);
    // nothing selected: back to the whole skin
    await h.page.keyboard.press('Escape');
    s = await skin();
    expect(s.clip).toMatchObject({ focus: undefined, drawGroup: undefined });
    // the group's clip taken off in its style
    await h.page.locator('.lrow', { hasText: `On ${part}` }).first().click();
    await h.page.locator('#clipParts .clipRow button.x').click();
    s = await skin();
    expect(s.doc.layers[0]!.clip).toBeUndefined();
    expect(s.clip.focus).toBeUndefined();
    // and on again: one selected unclipped group gets the clip itself
    await h.page.click('#skinDrawOnPart');
    await h.page.mouse.click(p[0]!, p[1]!);
    s = await skin();
    expect(s.doc.layers).toHaveLength(1);
    expect(s.doc.layers[0]!.clip).toEqual({ parts: [part] });

    // several parts (Q1): Shift+click adds a part to the selected clipped group and keeps picking; again takes it
    // off. (The fixture car has one skin mesh: the second part is one it lacks, picked through the call a click
    // makes; such a part is kept, listed as missing, and the clip shows on the parts the car has.)
    const part2 = 'door_RL';
    await h.page.click('#skinDrawOnPart');
    await h.page.evaluate((m) => (window as unknown as V).__beamngViewer.skinPick(m, true), part2);
    s = await skin();
    expect(s.doc.layers[0]!.clip).toEqual({ parts: [part, part2] });
    expect(s.doc.layers[0]!.name).toBe(`On ${part} + ${part2}`);
    expect(s.clip.picking).toBe('draw');
    expect(s.clip.focus).toBe(`${part} + ${part2}`);
    expect(await h.page.locator('.lrow .ctag').first().textContent()).toBe(`✂ ${part} + ${part2}`);
    // a real Shift+click on the flat skin: takes the clicked part off, again puts it back, and the picking goes on
    await h.page.keyboard.down('Shift');
    await h.page.mouse.click(p[0]!, p[1]!);
    s = await skin();
    expect([s.doc.layers[0]!.clip, s.clip.picking]).toEqual([{ parts: [part2] }, 'draw']);
    await h.page.mouse.click(p[0]!, p[1]!);
    expect((await skin()).doc.layers[0]!.clip).toEqual({ parts: [part2, part] });
    await h.page.evaluate((m) => (window as unknown as V).__beamngViewer.skinPick(m, true), part2);
    // the last part can't be taken off this way
    await h.page.mouse.click(p[0]!, p[1]!);
    s = await skin();
    expect(s.doc.layers[0]!.clip).toEqual({ parts: [part] });
    expect(s.note).toContain('at least one part');
    await h.page.keyboard.up('Shift');
    await h.page.keyboard.press('Escape');
    expect((await skin()).clip.picking).toBeUndefined();
    // the style's list: each part with ×, a missing one marked; × takes one off (the name follows); Add lists the
    // car's parts the group doesn't have yet
    await h.page.click('#skinDrawOnPart');
    await h.page.evaluate((m) => (window as unknown as V).__beamngViewer.skinPick(m, true), part2);
    await h.page.keyboard.press('Escape');
    await h.page.locator('.lrow', { hasText: `On ${part}` }).first().click();
    expect(await h.page.locator('#clipParts .clipRow span').allTextContents()).toEqual([part, `${part2} (not on this car)`]);
    expect(await h.page.locator('#clipNote').textContent()).toContain(`Not on this car (or hidden): ${part2}`);
    expect(await h.page.locator('#clipAdd option').count()).toBe(1);
    await h.page.locator('#clipParts .clipRow', { hasText: part2 }).locator('button.x').click();
    expect((await skin()).doc.layers[0]).toMatchObject({ name: `On ${part}`, clip: { parts: [part] } });
    // the last ×: whole skin again
    await h.page.locator('#clipParts .clipRow button.x').click();
    expect((await skin()).doc.layers[0]!.clip).toBeUndefined();
  }, 30_000);

  it('Skin mesh subpart: Subpart in the Draw on part list brushes the triangles of the part on the flat skin and the car (Shift takes off, double-click a piece, Shift+wheel sizes); one undo step per stroke; Whole and Esc', async () => {
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        skinMeshClient(mesh: string): number[] | undefined;
        skinSample(u: number, v: number): { color: number[] };
        worldScreen(p: [number, number, number]): [number, number];
        focus(p: [number, number, number], from: [number, number, number], dist: number): void;
      };
    };
    type L = { id: string; name: string; type: string; clip?: { parts: string[]; faces?: Record<string, number[]> }; children?: L[] };
    type Skin = { doc: { layers: L[] }; selection: string[]; note: string; undo: number; subpart?: { group: string; part: string; chosen: number; of: number; brushPx: number; pending: boolean } };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const colour = async (u: number, v: number) => (await h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinSample(a!, b!), [u, v])).color;
    /** wait out the double-click window, so a single click's stroke is committed */
    const settle = async () => {
      await h.page.waitForTimeout(450);
      await h.nextFrames(1);
    };
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    const part = 'skinned';
    // a group drawn on the part, with a rectangle over the whole sheet in it
    await h.page.click('#skinDrawOnPart');
    const p = (await h.page.evaluate((m) => (window as unknown as V).__beamngViewer.skinMeshClient(m), part))!;
    await h.page.mouse.click(p[0]!, p[1]!);
    await h.page.keyboard.press('r');
    const [x0, y0] = await at(0.02, 0.02);
    const [x1, y1] = await at(0.98, 0.98);
    await h.page.mouse.move(x0, y0);
    await h.page.mouse.down();
    await h.page.mouse.move(x1, y1, { steps: 3 });
    await h.page.mouse.up();
    await h.nextFrames(1);
    let s = await skin();
    const g = s.doc.layers[0]!;
    expect(g.children).toHaveLength(1);
    const off = await colour(0.9, 0.9);
    expect(await colour(0.4, 0.4)).not.toEqual(off);
    // Subpart on the group's row: the brush starts, nothing chosen yet (the part still shows whole)
    await h.page.locator('.lrow', { hasText: `On ${part}` }).first().click();
    await h.page.locator('#clipParts .clipRow button.sub').click();
    s = await skin();
    expect(s.subpart).toMatchObject({ group: g.id, part, chosen: 0 });
    expect(s.subpart!.of).toBeGreaterThan(0);
    expect(s.note).toContain(`Subpart of ${part}`);
    expect(await h.page.locator('#clipParts .clipRow button.sub').textContent()).toBe('Done');
    expect(await colour(0.4, 0.4)).not.toEqual(off);
    // a click in the part's skin triangle chooses the triangles there: one undo step, written as points
    const undo0 = s.undo;
    await h.page.mouse.click(...(await at(0.4, 0.4)));
    await settle();
    s = await skin();
    expect(s.subpart!.chosen).toBeGreaterThan(0);
    expect(s.subpart!.pending).toBe(false);
    expect(s.undo).toBe(undo0 + 1);
    const pts = s.doc.layers[0]!.clip!.faces![part]!;
    expect(pts.length).toBeGreaterThanOrEqual(2);
    expect(pts.slice(0, 2).map((x) => Math.round(x * 1000))).toEqual([417, 417]);
    expect(await h.page.locator('#clipParts .clipRow span').first().textContent()).toBe(`${part} (subpart)`);
    expect(await colour(0.4, 0.4)).not.toEqual(off);
    // Shift+drag takes them off: the part shows nothing now (one more step)
    const [a0, b0] = await at(0.35, 0.35);
    const [a1, b1] = await at(0.45, 0.45);
    await h.page.keyboard.down('Shift');
    await h.page.mouse.move(a0, b0);
    await h.page.mouse.down();
    await h.page.mouse.move(a1, b1, { steps: 3 });
    await h.page.mouse.up();
    await h.page.keyboard.up('Shift');
    await h.nextFrames(1);
    s = await skin();
    expect(s.subpart!.chosen).toBe(0);
    expect(s.undo).toBe(undo0 + 2);
    expect(await colour(0.4, 0.4)).toEqual(off);
    // undo brings the choice back (the brush follows the document)
    await h.page.keyboard.press('Control+z');
    s = await skin();
    expect(s.subpart!.chosen).toBeGreaterThan(0);
    await h.page.keyboard.press('Control+y');
    expect((await skin()).subpart!.chosen).toBe(0);
    // a double-click takes the whole linked piece, as one undo step (its two clicks merge into it)
    const u1 = (await skin()).undo;
    await h.page.mouse.dblclick(...(await at(0.4, 0.4)));
    await h.nextFrames(1);
    s = await skin();
    expect(s.subpart!.chosen).toBeGreaterThan(0);
    expect(s.subpart!.pending).toBe(false);
    expect(s.undo).toBe(u1 + 1);
    // Shift+wheel sizes the brush (on the flat skin and on the car) and does not zoom
    const px0 = s.subpart!.brushPx;
    await h.page.mouse.move(...(await at(0.6, 0.6)));
    await h.page.keyboard.down('Shift');
    await h.page.mouse.wheel(0, -200);
    await h.page.keyboard.up('Shift');
    await h.nextFrames(1);
    expect((await skin()).subpart!.brushPx).toBeGreaterThan(px0);
    // on the car: Shift+click on the cube takes the visible triangles under the brush off
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([1, 1, 0], [1, 1, 0.6], 2));
    await h.nextFrames(2);
    const c = await h.page.evaluate(() => (window as unknown as V).__beamngViewer.worldScreen([1, 1, 0]));
    const before = (await skin()).subpart!.chosen;
    await h.page.keyboard.down('Shift');
    await h.page.mouse.click(...c);
    await h.page.keyboard.up('Shift');
    await settle();
    s = await skin();
    expect(s.subpart!.chosen).toBeLessThan(before);
    // a plain click adds them back
    await h.page.mouse.click(...c);
    await settle();
    expect((await skin()).subpart!.chosen).toBe(before);
    // Esc ends the brush; Whole drops the subpart (one step)
    await h.page.keyboard.press('Escape');
    s = await skin();
    expect(s.subpart).toBeUndefined();
    expect(s.doc.layers[0]!.clip!.faces).toBeDefined();
    await h.page.locator('.lrow', { hasText: `On ${part}` }).first().click();
    await h.page.locator('#clipParts .clipRow button.whole').click();
    s = await skin();
    expect(s.doc.layers[0]!.clip).toEqual({ parts: [part] });
    expect(await h.page.locator('#clipParts .clipRow span').first().textContent()).toBe(part);
  }, 30_000);

  it('Skin mesh subpart lasso: L switches to the lasso; a freehand drag adds an area anywhere on the part, Shift+clicked points with Enter cut one; Backspace / Esc; the car ignores the lasso; brush strokes after a lasso are steps', async () => {
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        skinMeshClient(mesh: string): number[] | undefined;
        skinSample(u: number, v: number): { color: number[] };
        worldScreen(p: [number, number, number]): [number, number];
        focus(p: [number, number, number], from: [number, number, number], dist: number): void;
      };
    };
    type L = { id: string; type: string; clip?: { parts: string[]; faces?: Record<string, number[]>; steps?: Record<string, Array<{ lasso?: number[]; tris?: number[]; cut?: boolean }>> }; children?: L[] };
    type Skin = { doc: { layers: L[] }; undo: number; note: string; subpart?: { mode: string; steps: number; lasso: number } };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const colour = async (u: number, v: number) => (await h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinSample(a!, b!), [u, v])).color;
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    const part = 'skinned';
    await h.page.click('#skinDrawOnPart');
    const p = (await h.page.evaluate((m) => (window as unknown as V).__beamngViewer.skinMeshClient(m), part))!;
    await h.page.mouse.click(p[0]!, p[1]!);
    await h.page.keyboard.press('r');
    const [x0, y0] = await at(0.02, 0.02);
    const [x1, y1] = await at(0.98, 0.98);
    await h.page.mouse.move(x0, y0);
    await h.page.mouse.down();
    await h.page.mouse.move(x1, y1, { steps: 3 });
    await h.page.mouse.up();
    await h.nextFrames(1);
    const off = await colour(0.9, 0.9);
    await h.page.locator('.lrow', { hasText: `On ${part}` }).first().click();
    await h.page.locator('#clipParts .clipRow button.sub').click();
    // L: the lasso (the mode buttons show it)
    await h.page.keyboard.press('l');
    expect((await skin()).subpart!.mode).toBe('lasso');
    expect(await h.page.locator('#clipParts .clipModes button.mode-lasso').getAttribute('class')).toContain('on');
    // a freehand drag around (0.4, 0.4): only that area of the part shows (off the triangle edges)
    const u0 = (await skin()).undo;
    await h.page.mouse.move(...(await at(0.35, 0.35)));
    await h.page.mouse.down();
    for (const [u, v] of [[0.45, 0.35], [0.45, 0.45], [0.35, 0.45]] as const) await h.page.mouse.move(...(await at(u, v)), { steps: 8 });
    await h.page.mouse.up();
    await h.nextFrames(1);
    let s = await skin();
    expect(s.subpart).toMatchObject({ mode: 'lasso', steps: 1, lasso: 0 });
    expect(s.undo).toBe(u0 + 1);
    const step = s.doc.layers[0]!.clip!.steps![part]![0]!;
    expect(step.lasso!.length).toBeGreaterThanOrEqual(8);
    expect(step.cut).toBeUndefined();
    expect(s.doc.layers[0]!.clip!.faces).toBeUndefined();
    expect(await colour(0.4, 0.4)).not.toEqual(off);
    expect(await colour(0.3, 0.6)).toEqual(off);
    // points by clicks: Backspace drops the last, Esc drops the lasso (Subpart stays on)
    await h.page.mouse.click(...(await at(0.3, 0.55)));
    await h.page.mouse.click(...(await at(0.32, 0.6)));
    expect((await skin()).subpart!.lasso).toBe(4);
    await h.page.keyboard.press('Backspace');
    expect((await skin()).subpart!.lasso).toBe(2);
    await h.page.keyboard.press('Escape');
    s = await skin();
    expect([s.subpart?.lasso, s.subpart?.steps]).toEqual([0, 1]);
    // Shift-started points closed with Enter: a cut in the middle of the area
    await h.page.keyboard.down('Shift');
    await h.page.mouse.click(...(await at(0.38, 0.38)));
    await h.page.keyboard.up('Shift');
    await h.page.mouse.click(...(await at(0.42, 0.38)));
    await h.page.mouse.click(...(await at(0.42, 0.42)));
    await h.page.mouse.click(...(await at(0.38, 0.42)));
    await h.page.keyboard.press('Enter');
    await h.nextFrames(1);
    s = await skin();
    expect(s.subpart!.steps).toBe(2);
    expect(s.doc.layers[0]!.clip!.steps![part]![1]).toMatchObject({ cut: true });
    expect(s.doc.layers[0]!.clip!.steps![part]![1]!.lasso).toHaveLength(8);
    expect(await colour(0.4, 0.4)).toEqual(off);
    expect(await colour(0.36, 0.36)).not.toEqual(off);
    // the car ignores the lasso: a click there changes nothing
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([1, 1, 0], [1, 1, 0.6], 2));
    await h.nextFrames(2);
    const c = await h.page.evaluate(() => (window as unknown as V).__beamngViewer.worldScreen([1, 1, 0]));
    await h.page.mouse.click(...c);
    await h.page.waitForTimeout(450);
    s = await skin();
    expect([s.subpart?.mode, s.subpart?.steps, s.subpart?.lasso]).toEqual(['lasso', 2, 0]);
    // B: the brush; after a lasso its strokes are steps of their own (they come after it): the hole fills again
    await h.page.keyboard.press('b');
    await h.page.mouse.click(...(await at(0.4, 0.4)));
    await h.page.waitForTimeout(450);
    await h.nextFrames(1);
    s = await skin();
    expect(s.subpart!.steps).toBe(3);
    expect(s.doc.layers[0]!.clip!.steps![part]![2]!.tris!.length).toBeGreaterThanOrEqual(2);
    expect(await colour(0.4, 0.4)).not.toEqual(off);
    // undo takes the stroke back
    await h.page.keyboard.press('Control+z');
    expect((await skin()).subpart!.steps).toBe(2);
    // Esc ends Subpart; the row says subpart, Whole drops the steps too
    await h.page.keyboard.press('Escape');
    expect((await skin()).subpart).toBeUndefined();
    await h.page.locator('.lrow', { hasText: `On ${part}` }).first().click();
    expect(await h.page.locator('#clipParts .clipRow span').first().textContent()).toBe(`${part} (subpart)`);
    await h.page.locator('#clipParts .clipRow button.whole').click();
    expect((await skin()).doc.layers[0]!.clip).toEqual({ parts: [part] });
  }, 30_000);

  it('Skin relief: the Relief section raises or sinks a layer (normal map tilts at its outline, flat inside), the edge and a tile shape it, the fx line names it, View: relief shows it, and the export adds the normal map', async () => {
    type V = { __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number]; skinNormalAt(u: number, v: number): number[]; skinFlatPixel(u: number, v: number): number[] } };
    type Skin = { doc: SkinDoc; relief: { on: number; made: number; size: number[]; last?: number[] | 'full' } };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const nrm = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinNormalAt(a!, b!), [u, v]);
    const set = (id: string, v: string, ev: 'input' | 'change' = 'change') =>
      h.page.locator(`#${id}`).evaluate((el: HTMLInputElement, [val, e]) => {
        el.value = val!;
        el.dispatchEvent(new Event(e!));
      }, [v, ev]);
    const next = async <T extends WebviewToHost['type']>(type: T, from: number): Promise<Extract<WebviewToHost, { type: T }>> => {
      for (let i = 0; i < 200; i++) {
        const m = h.fromWebview.slice(from).find((x) => x.type === type);
        if (m) return m as Extract<WebviewToHost, { type: T }>;
        await h.page.waitForTimeout(25);
      }
      throw new Error(`no ${type} from the webview`);
    };
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    // a rectangle from (0.3, 0.3) to (0.5, 0.5), selected
    await h.page.keyboard.press('r');
    const [x0, y0] = await at(0.3, 0.3);
    const [x1, y1] = await at(0.5, 0.5);
    await h.page.mouse.move(x0, y0);
    await h.page.mouse.down();
    await h.page.mouse.move(x1, y1, { steps: 3 });
    await h.page.mouse.up();
    await h.nextFrames(1);
    let s = await skin();
    expect(s.relief.on).toBe(0);
    expect(await nrm(0.4, 0.4)).toEqual([0, 0, 0, 0]); // no relief: a 1×1 blank
    // Relief on: raised by default, with an edge
    await h.page.locator('#relOn').check();
    await h.nextFrames(1);
    s = await skin();
    expect(s.doc.layers[0]!.type !== 'group' && s.doc.layers[0]!.material.relief).toEqual({ source: 'shape', height: 0.5, edge: 3 });
    expect(s.relief.on).toBe(1);
    expect(s.relief.made).toBeGreaterThan(0);
    // the normal map's pixels across the left / right edge (live pixels of the relief canvas)
    const rw = s.relief.size[0]!;
    const across = async (u: number, v: number, ch: 0 | 1, horizontal = true) => {
      const out: number[] = [];
      for (let i = -4; i <= 4; i++) out.push((await (horizontal ? nrm(u + i / rw, v) : nrm(v, u + i / rw)))[ch]!);
      return out;
    };
    const flat = (p: number[]) => p.slice(0, 3).every((x, i) => Math.abs(x - [128, 128, 255][i]!) <= 2);
    // flat in the middle, and flat just outside the outline (user, 2026-12-07: the edge must not round off past it)
    expect(flat(await nrm(0.4, 0.4))).toBe(true);
    for (const u of [0.3 - 3 / rw, 0.5 + 3 / rw]) expect(flat(await nrm(u, 0.4))).toBe(true);
    // at the left edge the surface rises to the right, so the normal leans left (red low); at the right edge right
    expect(Math.min(...(await across(0.3, 0.4, 0)))).toBeLessThan(118);
    expect(Math.max(...(await across(0.5, 0.4, 0)))).toBeGreaterThan(138);
    // the top edge rises down the image: the normal leans up, green (DirectX: bright = facing down) goes low
    expect(Math.min(...(await across(0.3, 0.4, 1, false)))).toBeLessThan(118);
    // sunk: the other way round
    await set('relHeight', '-60');
    await h.nextFrames(1);
    s = await skin();
    expect((s.doc.layers[0] as { material: { relief: { height: number } } }).material.relief.height).toBe(-0.6);
    // only the layer's area was worked out again (user, 2026-12-07: the whole sheet each frame dropped below 10 fps)
    const last = s.relief.last;
    expect(Array.isArray(last)).toBe(true);
    const [lx0, ly0, lx1, ly1] = last as number[];
    expect(((lx1! - lx0!) * (ly1! - ly0!)) / (s.relief.size[0]! * s.relief.size[1]!)).toBeLessThan(0.1);
    expect(Math.max(...(await across(0.3, 0.4, 0)))).toBeGreaterThan(138);
    expect(flat(await nrm(0.3 - 3 / rw, 0.4))).toBe(true);
    expect(await h.page.locator('#relHeightVal').textContent()).toBe('sunk 60 %');
    expect(await h.page.locator('.fxl', { hasText: 'Relief (sunk)' }).count()).toBe(1);
    // a sharp edge (0): the wall in the outline's pixels only; a wide one slopes further in, never further out
    await set('relEdge', '0');
    await h.nextFrames(1);
    const sharpIn = await nrm(0.3 + 6 / rw, 0.4);
    expect(flat(sharpIn)).toBe(true);
    await set('relEdge', '30');
    await h.nextFrames(1);
    const wideIn = await nrm(0.3 + 6 / rw, 0.4);
    expect(Math.abs(wideIn[0]! - 128)).toBeGreaterThan(Math.abs(sharpIn[0]! - 128));
    expect(flat(await nrm(0.3 - 3 / rw, 0.4))).toBe(true);
    // a tile of its own: the inside is no longer flat
    await set('relSource', 'tile');
    await set('relTile', 'builtin:lines');
    await h.nextFrames(1);
    s = await skin();
    expect((s.doc.layers[0] as { material: { relief: { source: string; tile?: { tile: string } } } }).material.relief).toMatchObject({ source: 'tile', tile: { tile: 'builtin:lines' } });
    const row = await Promise.all([0.39, 0.4, 0.41, 0.42].map((u) => nrm(u, 0.4)));
    expect(row.some((p) => Math.abs(p[0]! - 128) > 4 || Math.abs(p[1]! - 128) > 4)).toBe(true);
    // the flat view's relief view draws
    await set('skinChannel', '3');
    await h.nextFrames(1);
    expect((await h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinFlatPixel(0.4, 0.4)))[3]).toBe(255);
    await set('skinChannel', '0');
    // the export: the normal map after the three maps, at the export size
    let at0 = h.fromWebview.length;
    await h.page.click('#skinExport');
    const save = await next('skin/save', at0);
    at0 = h.fromWebview.length;
    await h.send({ type: 'skin/result', action: 'save', ok: true, path: 'C:\\mods\\police\\skins\\relief.skin.json', doc: { ...save.doc, name: 'relief' } });
    const exp = await next('skin/export', at0);
    expect(exp.files.map((f) => f.map)).toEqual(['color', 'metallic', 'roughness', 'normal']);
    // the host's answer ends the export (the editor stays busy until then: later cases' buttons would do nothing)
    await h.send({ type: 'skin/result', action: 'export', ok: true, path: exp.path, files: [] });
    await h.nextFrames(1);
    // Relief off: no normal map in the state
    await h.page.locator('#relOn').uncheck();
    await h.nextFrames(1);
    expect((await skin()).relief.on).toBe(0);
    expect(h.problems()).toEqual([]);
  }, 30_000);

  it('Orbit centre: Ctrl+Shift+click on the car makes the camera turn around that point (gliding there, nothing selected); Home goes back to the car centre', async () => {
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        worldScreen(p: [number, number, number]): [number, number];
        focus(p: [number, number, number], from: [number, number, number], dist: number): void;
      };
    };
    type O = { orbit: { target: number[]; centre: number[]; gliding: boolean; note: string; distance: number }; selectedPart?: string };
    const st = async () => (await h.state()) as unknown as O;
    const near = (a: number[], b: number[], tol: number) => a.every((x, i) => Math.abs(x - b[i]!) <= tol);
    const settle = async () => {
      for (let i = 0; i < 40 && (await st()).orbit.gliding; i++) await h.page.waitForTimeout(25);
      await h.nextFrames(1);
    };
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    // look down at the skinned cube (1, 1, 0); its top face is at z = 0.2
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([1, 1, 0], [0.3, 0.3, 1], 3));
    await h.nextFrames(2);
    const before = await st();
    const p: [number, number, number] = [1.1, 1.05, 0.2];
    const xy = await h.page.evaluate((q) => (window as unknown as V).__beamngViewer.worldScreen(q), p);
    await h.page.keyboard.down('Control');
    await h.page.keyboard.down('Shift');
    await h.page.mouse.click(...xy);
    await h.page.keyboard.up('Shift');
    await h.page.keyboard.up('Control');
    await settle();
    let s = await st();
    // the centre is the clicked spot on the cube's surface; nothing got selected
    expect(near(s.orbit.target, p, 0.03)).toBe(true);
    expect(s.selectedPart).toBe(before.selectedPart);
    expect(s.orbit.note).toContain('Orbit centre set');
    // the view slid there: the point is now in the middle of the screen
    const mid = await h.page.evaluate((q) => (window as unknown as V).__beamngViewer.worldScreen(q), p);
    const box = (await h.page.locator('#view').boundingBox())!;
    expect(Math.hypot(mid[0] - (box.x + box.width / 2), mid[1] - (box.y + box.height / 2))).toBeLessThan(3);
    // Home: back to the car's centre
    await h.page.keyboard.press('Home');
    await settle();
    s = await st();
    expect(near(s.orbit.target, s.orbit.centre, 1e-3)).toBe(true);
    expect(s.orbit.note).toContain('back to the middle');
    // empty space: says so, the centre stays
    await h.page.keyboard.down('Control');
    await h.page.keyboard.down('Shift');
    await h.page.mouse.click(box.x + box.width - 6, box.y + box.height / 2); // right edge: no toolbar, no car
    await h.page.keyboard.up('Shift');
    await h.page.keyboard.up('Control');
    await settle();
    s = await st();
    expect(near(s.orbit.target, s.orbit.centre, 1e-3)).toBe(true);
    expect(s.orbit.note).toContain('nothing under the pointer');
    expect(h.problems()).toEqual([]);
  }, 30_000);

  it('Skin box select (Q2) and points (Q3): a box selects the layers wholly inside it; with a polygon selected it selects points, which drag together, G / S / R with typed values, Esc goes back, Delete removes them; the points box scales them', async () => {
    type V = { __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number]; skinHandles(): Array<{ kind: string; index?: number; pts?: boolean; at: [number, number] }> } };
    type L = { id: string; type: string; points?: Array<[number, number]> };
    type Skin = { doc: { width: number; height: number; layers: L[] }; selection: string[]; points: number[]; pointBox: boolean; transform?: string; undo: number; note: string };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const drag = async (a: [number, number], b: [number, number]) => {
      const [x0, y0] = await at(...a);
      const [x1, y1] = await at(...b);
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 4 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    };
    const poly = async () => (await skin()).doc.layers.find((l) => l.id === 'p1')!.points!;
    const near = (a: Array<[number, number]>, b: Array<[number, number]>) => a.every((p, i) => Math.abs(p[0] - b[i]![0]) < 1e-4 && Math.abs(p[1] - b[i]![1]) < 1e-4);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    const mat = { color: '#ff0000', metallic: 0, roughness: 0.5 };
    const rect = (id: string, x: number) => ({ id, name: id, visible: true, locked: false, opacity: 1, type: 'shape', kind: 'rect', rotation: 0, box: { x, y: 0.3, w: 0.04, h: 0.04 }, material: mat });
    const doc: SkinDoc = {
      version: 1,
      name: 'boxsel',
      vehicle: 'fixture',
      width: 2048,
      height: 1024,
      background: { color: '#ffffff', metallic: 0, roughness: 0.5 },
      layers: [
        rect('r1', 0.2),
        rect('r2', 0.35),
        { id: 'p1', name: 'p1', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'polygon', rotation: 0, points: [[0.5, 0.5], [0.6, 0.5], [0.6, 0.6], [0.5, 0.6]], material: mat },
      ] as SkinDoc['layers'],
    };
    await h.send({ type: 'skin/result', action: 'open', ok: true, doc });
    await h.page.click('#skinFit');
    await h.nextFrames(1);

    // Q2: a box from an empty spot selects what is wholly inside it; partly inside is left out; Shift adds
    await drag([0.15, 0.24], [0.4, 0.36]);
    expect((await skin()).selection).toEqual(['r1', 'r2']);
    await drag([0.15, 0.24], [0.3, 0.36]);
    expect((await skin()).selection).toEqual(['r1']);
    await h.page.keyboard.down('Shift');
    await drag([0.32, 0.24], [0.4, 0.36]);
    await h.page.keyboard.up('Shift');
    expect((await skin()).selection).toEqual(['r1', 'r2']);
    // a click on an empty spot still unselects
    const [ex, ey] = await at(0.8, 0.1);
    await h.page.mouse.click(ex, ey);
    expect((await skin()).selection).toEqual([]);

    // Q3: the polygon selected, a box picks its points (the polygon stays selected)
    const [px, py] = await at(0.55, 0.55);
    await h.page.mouse.click(px, py);
    expect((await skin()).selection).toEqual(['p1']);
    await drag([0.58, 0.45], [0.65, 0.65]);
    let s = await skin();
    expect([s.selection, s.points]).toEqual([['p1'], [1, 2]]);
    // dragging one selected point moves both
    const [hx, hy] = await at(0.6, 0.5);
    const [tx, ty] = await at(0.62, 0.5);
    await h.page.mouse.move(hx, hy);
    await h.page.mouse.down();
    await h.page.mouse.move(tx, ty, { steps: 3 });
    await h.page.mouse.up();
    await h.nextFrames(1);
    let p = await poly();
    expect(near(p, [[0.5, 0.5], [0.62, 0.5], [0.62, 0.6], [0.5, 0.6]])).toBe(true);
    // S, a typed 2, Enter: twice as far from their centre (one undo step)
    const undo0 = (await skin()).undo;
    await h.page.keyboard.press('s');
    expect((await skin()).transform).toMatch(/^Scale /);
    await h.page.keyboard.type('2');
    await h.page.keyboard.press('Enter');
    s = await skin();
    expect(s.transform).toBeUndefined();
    expect(s.undo).toBe(undo0 + 1);
    p = await poly();
    expect(near(p, [[0.5, 0.5], [0.62, 0.45], [0.62, 0.65], [0.5, 0.6]])).toBe(true);
    // R 90, then Esc: back as it was, no undo step
    await h.page.keyboard.press('r');
    await h.page.keyboard.type('90');
    expect(near(await poly(), p)).toBe(false);
    await h.page.keyboard.press('Escape');
    expect(near(await poly(), p)).toBe(true);
    expect((await skin()).undo).toBe(undo0 + 1);
    // G X 20, Enter: 20 image pixels along X only (R did not make a rectangle: the points took it)
    await h.page.keyboard.press('g');
    await h.page.keyboard.press('x');
    await h.page.keyboard.type('20');
    await h.page.keyboard.press('Enter');
    const du = 20 / 2048;
    expect(near(await poly(), [[0.5, 0.5], [0.62 + du, 0.45], [0.62 + du, 0.65], [0.5, 0.6]])).toBe(true);
    expect((await skin()).doc.layers).toHaveLength(3);
    // the points box: two points selected, scale corners and a rotate handle that act on the points
    await h.page.click('#skinPointBox');
    expect((await skin()).pointBox).toBe(true);
    const hs = await h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinHandles());
    expect(hs.filter((x) => x.pts).map((x) => x.kind)).toEqual(['scale', 'scale', 'scale', 'scale', 'rotate']);
    // drag the bottom-right corner of the points' box away by its own size: the points twice as far apart
    const before = await poly();
    const br = hs.find((x) => x.pts && x.kind === 'scale' && (x as { corner?: number }).corner === 2)!;
    const tl = hs.find((x) => x.pts && x.kind === 'scale' && (x as { corner?: number }).corner === 0)!;
    await h.page.mouse.move(br.at[0], br.at[1]);
    await h.page.mouse.down();
    await h.page.mouse.move(2 * br.at[0] - tl.at[0], 2 * br.at[1] - tl.at[1], { steps: 3 });
    await h.page.mouse.up();
    await h.nextFrames(1);
    p = await poly();
    expect(p[2]![1] - p[1]![1]).toBeCloseTo(2 * (before[2]![1] - before[1]![1]), 3);
    expect(near([p[0]!, p[3]!], [before[0]!, before[3]!])).toBe(true);
    await h.page.click('#skinPointBox');
    // Shift+click a point adds it; Esc unselects the points, not the polygon
    const pt0 = (await h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinHandles())).find((x) => x.kind === 'point' && x.index === 0)!;
    await h.page.keyboard.down('Shift');
    await h.page.mouse.click(pt0.at[0], pt0.at[1]);
    await h.page.keyboard.up('Shift');
    expect((await skin()).points).toEqual([0, 1, 2]);
    await h.page.keyboard.press('Escape');
    s = await skin();
    expect([s.selection, s.points]).toEqual([['p1'], []]);
    // Delete removes selected points (the polygon keeps at least 3)
    await h.page.mouse.click(pt0.at[0], pt0.at[1]);
    expect((await skin()).points).toEqual([0]);
    await h.page.keyboard.press('Delete');
    s = await skin();
    expect((await poly()).length).toBe(3);
    expect(s.doc.layers).toHaveLength(3);
    // with no points selected, R is the rectangle tool again
    await h.page.keyboard.press('r');
    expect(((await h.state()) as unknown as { skin: { tool: string } }).skin.tool).toBe('rect');
    await h.page.keyboard.press('v');

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 30_000);

  it('Skin guides (rulers): drag guides out of the rulers; moved shapes snap edges, points snap onto a crossing; Alt and the snap toggle place freely; select, nudge, turn, delete, undo; drop on a ruler removes; hidden guides do nothing', async () => {
    type V = { __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number]; skinHandles(): Array<{ kind: string; index?: number; at: [number, number] }> } };
    type G = { id: string; at: [number, number]; angle: number };
    type L = { id: string; box?: { x: number; y: number; w: number; h: number }; points?: Array<[number, number]> };
    type Skin = { doc: { layers: L[]; guides?: G[] }; guides: { list: G[]; selected?: string; shown: boolean; snap: boolean; hit: string[] }; selection: string[]; undo: number };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const dragPx = async (a: [number, number], b: [number, number], mid?: () => Promise<void>) => {
      await h.page.mouse.move(a[0], a[1]);
      await h.page.mouse.down();
      await mid?.();
      await h.page.mouse.move(b[0], b[1], { steps: 4 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    };
    const drag = async (a: [number, number], b: [number, number], mid?: () => Promise<void>) => dragPx(await at(...a), await at(...b), mid);
    const r1 = async () => (await skin()).doc.layers.find((l) => l.id === 'r1')!.box!;
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    const aspect = ((await h.state()) as unknown as { skin: { view: { aspect: number } } }).skin.view.aspect;
    const mat = { color: '#ff0000', metallic: 0, roughness: 0.5 };
    const doc: SkinDoc = {
      version: 1,
      name: 'guides',
      vehicle: 'fixture',
      // the view's own proportions (an earlier case may have loaded a square reference): angles on screen and in the image agree
      width: Math.round(1024 * aspect),
      height: 1024,
      background: { color: '#ffffff', metallic: 0, roughness: 0.5 },
      layers: [
        { id: 'r1', name: 'r1', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.2, y: 0.6, w: 0.04, h: 0.08 }, material: mat },
        { id: 'p1', name: 'p1', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'polygon', rotation: 0, points: [[0.6, 0.6], [0.7, 0.6], [0.7, 0.7]], material: mat },
      ] as SkinDoc['layers'],
    };
    await h.send({ type: 'skin/result', action: 'open', ok: true, doc });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    // the flat view's corner (measured in Skin mode: hidden before, it has no size)
    const flat = await h.page.evaluate(() => {
      const r = document.getElementById('flat')!.getBoundingClientRect();
      return { left: r.left, top: r.top };
    });
    let s = await skin();
    if (!s.guides.shown) await h.page.click('#skinGuides');
    if (!s.guides.snap) await h.page.click('#skinSnap');
    s = await skin();
    expect([s.guides.shown, s.guides.snap, s.guides.list]).toEqual([true, true, []]);
    const undo0 = s.undo;

    // a horizontal guide out of the top ruler, a vertical one out of the left ruler (one undo step each)
    const [hx] = await at(0.6, 0.3);
    await dragPx([hx, flat.top + 9], await at(0.6, 0.3));
    const [, vy] = await at(0.4, 0.85);
    await dragPx([flat.left + 9, vy], await at(0.4, 0.85));
    s = await skin();
    expect(s.guides.list.map((g) => g.angle)).toEqual([0, Math.PI / 2]);
    expect(s.undo).toBe(undo0 + 2);
    const gy = s.guides.list[0]!.at[1];
    const gx = s.guides.list[1]!.at[0];
    expect(gy).toBeCloseTo(0.3, 2);
    expect(gx).toBeCloseTo(0.4, 2);
    // a click on a ruler without dragging makes nothing
    await h.page.mouse.click(hx, flat.top + 9);
    expect((await skin()).guides.list).toHaveLength(2);

    // the rectangle moved near both guides: its left edge lands on the vertical one, its top on the horizontal one
    const b0 = await r1();
    await drag([0.2, 0.6], [0.2 + (gx - (b0.x - b0.w / 2)) + 0.003, 0.6 + (gy - (b0.y - b0.h / 2)) - 0.004]);
    let b = await r1();
    expect(b.x - b.w / 2).toBeCloseTo(gx, 6);
    expect(b.y - b.h / 2).toBeCloseTo(gy, 6);
    // with Alt held during the drag (Alt at the press pans), it goes where the pointer says
    const free = async (mid?: () => Promise<void>) => {
      const c = await r1();
      // ~5 screen pixels: past a click (3 px), well inside snapping reach (8 px)
      const [sx, sy] = await at(c.x, c.y);
      await dragPx([sx, sy], [sx - 5, sy + 6], mid);
      return r1();
    };
    b = await free(async () => {
      await h.page.keyboard.down('Alt');
    });
    await h.page.keyboard.up('Alt');
    expect(b.x - b.w / 2).toBeLessThan(gx - 0.001);
    expect(b.x - b.w / 2).not.toBeCloseTo(gx, 6);
    // the snap toggle off: the same
    await h.page.keyboard.press('Control+z');
    await h.page.click('#skinSnap');
    expect((await skin()).guides.snap).toBe(false);
    b = await free();
    expect(b.x - b.w / 2).not.toBeCloseTo(gx, 6);
    await h.page.keyboard.press('Control+z');
    await h.page.click('#skinSnap');

    // a polygon point dragged near the crossing lands on it
    const [px, py] = await at(0.68, 0.64);
    await h.page.mouse.click(px, py);
    expect((await skin()).selection).toEqual(['p1']);
    const pt0 = (await h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinHandles())).find((x) => x.kind === 'point' && x.index === 0)!;
    await dragPx(pt0.at, await at(gx + 0.002, gy - 0.003));
    const p0 = (await skin()).doc.layers.find((l) => l.id === 'p1')!.points![0]!;
    expect(p0[0]).toBeCloseTo(gx, 6);
    expect(p0[1]).toBeCloseTo(gy, 6);
    // the whole polygon moved: a corner snaps (its points [gx, gy], [0.7, 0.6], [0.7, 0.7]; the last one near the vertical guide)
    const du = gx + 0.003 - 0.7;
    await drag([0.68, 0.64], [0.68 + du, 0.64 + 0.05]);
    const pp = (await skin()).doc.layers.find((l) => l.id === 'p1')!.points!;
    expect(pp[2]![0]).toBeCloseTo(gx, 6);
    expect(pp[1]![0]).toBeCloseTo(gx, 6);
    expect(pp[2]![1]).toBeCloseTo(0.75, 2);

    // a click on a guide selects it (not the layers): arrows nudge it, Delete removes it, Ctrl+Z brings it back
    const [ex, ey] = await at(0.9, gy);
    await h.page.mouse.click(ex, ey);
    s = await skin();
    expect([s.guides.selected, s.selection]).toEqual([s.guides.list[0]!.id, []]);
    await h.page.keyboard.press('ArrowDown');
    expect((await skin()).guides.list[0]!.at[1]).toBeCloseTo(gy + 1 / 1024, 6);
    await h.page.keyboard.press('Delete');
    expect((await skin()).guides.list).toHaveLength(1);
    await h.page.keyboard.press('Control+z');
    s = await skin();
    expect(s.guides.list).toHaveLength(2);
    // its knob turns it about its pivot (Shift: 15° steps): up and right on screen is 45°
    await h.page.mouse.click(ex, ey);
    const g0 = (await skin()).guides.list[0]!;
    const [cx, cy] = await at(g0.at[0], g0.at[1]);
    await h.page.keyboard.down('Shift');
    await dragPx([cx + 60, cy], [cx + 50, cy - 47]);
    await h.page.keyboard.up('Shift');
    expect((await skin()).guides.list[0]!.angle).toBeCloseTo((3 * Math.PI) / 4, 6);
    await h.page.keyboard.press('Escape');
    expect((await skin()).guides.selected).toBeUndefined();

    // turning the rectangle: within 3° of the angled guide (135°) its sides line up with it exactly
    const rb = await r1();
    const [rx, ry] = await at(rb.x, rb.y);
    await h.page.mouse.click(rx, ry);
    expect((await skin()).selection).toEqual(['r1']);
    const rot = (await h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinHandles())).find((x) => x.kind === 'rotate')!;
    // the handle is straight above the centre; a pointer at -43° (screen) asks for a 47° turn: 45° it is
    const turnTo = (deg: number): [number, number] => [rx + 80 * Math.cos((deg * Math.PI) / 180), ry + 80 * Math.sin((deg * Math.PI) / 180)];
    await dragPx(rot.at, turnTo(-43));
    const quarter = (a: number) => ((a % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    let rr = (await skin()).doc.layers.find((l) => l.id === 'r1') as unknown as { rotation: number };
    expect(quarter(rr.rotation)).toBeCloseTo(Math.PI / 4, 6);
    await h.page.keyboard.press('Control+z');
    // far from it (a 30° turn): as the pointer says
    const rot2 = (await h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinHandles())).find((x) => x.kind === 'rotate')!;
    await dragPx(rot2.at, turnTo(-60));
    rr = (await skin()).doc.layers.find((l) => l.id === 'r1') as unknown as { rotation: number };
    expect(quarter(rr.rotation)).not.toBeCloseTo(Math.PI / 4, 2);
    await h.page.keyboard.press('Control+z');
    await h.page.keyboard.press('Escape');

    // the vertical guide dragged onto the left ruler is removed
    const [, y2] = await at(gx, 0.9);
    await dragPx(await at(gx, 0.9), [flat.left + 9, y2]);
    expect((await skin()).guides.list.map((g) => g.angle)).toEqual([(3 * Math.PI) / 4]);

    // hidden: no rulers to drag from, and nothing grabs or snaps
    await h.page.click('#skinGuides');
    expect((await skin()).guides.shown).toBe(false);
    await dragPx([hx, flat.top + 9], await at(0.6, 0.5));
    expect((await skin()).guides.list).toHaveLength(1);
    await h.page.click('#skinGuides');
    // Shift+click the guides button: every guide removed (one undo step)
    await h.page.click('#skinGuides', { modifiers: ['Shift'] });
    expect((await skin()).guides.list).toEqual([]);
    await h.page.keyboard.press('Control+z');
    expect((await skin()).guides.list).toHaveLength(1);

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 30_000);

  it('Agent (MCP) requests: state enters Skin mode; parts, edit as one undo step with refs, what parts a layer covers, renders as PNG, errors change nothing, select, undo', async () => {
    type V = { __beamngViewer: { setMode(m: string): void } };
    type Reply = { ok: boolean; result?: any; error?: string };
    let seq = 9000;
    const ask = async (req: AgentRequest): Promise<Reply> => {
      const id = ++seq;
      const from = h.fromWebview.length;
      await h.send({ type: 'agent/request', id, req });
      for (let i = 0; i < 400; i++) {
        const m = h.fromWebview.slice(from).find((x) => x.type === 'agent/reply' && x.id === id) as Reply | undefined;
        if (m) return m;
        await h.page.waitForTimeout(25);
      }
      throw new Error(`no agent/reply to ${req.op}`);
    };
    type Skin = { doc: SkinDoc; selection: string[]; undo: number; mode: boolean };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    // the first request takes the viewer into Skin mode
    let r = await ask({ op: 'state', layers: false });
    expect(r).toMatchObject({ ok: true });
    expect((await skin()).mode).toBe(true);
    const doc: SkinDoc = { version: 1, name: 'agent', vehicle: 'fixture', width: 2048, height: 1024, background: { color: '#ffffff', metallic: 0, roughness: 0.5 }, layers: [] };
    await h.send({ type: 'skin/result', action: 'open', ok: true, doc });
    await h.nextFrames(1);
    r = await ask({ op: 'state', layers: true });
    expect(r.result).toMatchObject({ project: { name: 'agent', width: 2048, height: 1024, file: null }, outline: [], layers: [] });
    // the parts: the fixture's skin mesh with its UV bounds
    r = await ask({ op: 'parts' });
    const part = r.result.parts[0] as { mesh: string; uvBox: number[]; centre: number[]; share: number };
    expect(part.mesh).toBe('skinned');
    expect(part.share).toBeGreaterThan(0);
    const [cu, cv] = part.centre as [number, number];
    // one call: a group clipped to the part, a rectangle in it (through the ref), and one far off the parts
    const undo0 = (await skin()).undo;
    r = await ask({
      op: 'apply',
      ops: [
        { op: 'add', ref: 'g', layer: { type: 'group', name: 'On skinned', clip: { parts: ['skinned'] } } },
        { op: 'add', parent: '$g', ref: 'r', layer: { type: 'shape', kind: 'rect', box: { x: cu, y: cv, w: 0.02, h: 0.02 }, material: { color: '#0000ff' } } },
        { op: 'add', layer: { type: 'shape', kind: 'ellipse', name: 'Off the car', box: { x: 0.99, y: 0.99, w: 0.01, h: 0.01 } } },
      ],
    });
    expect(r.ok).toBe(true);
    let s = await skin();
    expect(s.undo).toBe(undo0 + 1);
    expect(s.selection).toEqual(r.result.made);
    expect(s.doc.layers.map((l) => l.name)).toEqual(['On skinned', 'Off the car']);
    const rid = r.result.refs.r as string;
    // which parts each layer lies over
    r = await ask({ op: 'layerParts' });
    const lp = r.result as Array<{ id: string; name: string; parts: Array<{ part: string; share: number }> }>;
    expect(lp.find((x) => x.id === rid)!.parts[0]).toEqual({ part: 'skinned', share: 1 });
    expect(lp.find((x) => x.name === 'Off the car')!.parts[0]!.part).toMatch(/no part/);
    // renders: PNGs of the asked size
    r = await ask({ op: 'render', views: ['flat_mask', 'left'], width: 512 });
    const ims = r.result.images as Array<{ view: string; width: number; height: number; bytes: unknown }>;
    expect(ims.map((x) => [x.view, x.width, x.height])).toEqual([['flat_mask', 512, 256], ['left', 512, 288]]);
    const b0 = Object.values(ims[0]!.bytes as Record<string, number>).slice(0, 4);
    expect(b0).toEqual([0x89, 0x50, 0x4e, 0x47]);
    // a wrong operation: nothing changes, the reason comes back
    r = await ask({ op: 'apply', ops: [{ op: 'rename', id: rid, name: 'ok' }, { op: 'delete', id: 'nope' }] });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('Nothing changed: ops[1].id: no layer "nope"') });
    expect((await skin()).undo).toBe(undo0 + 1);
    // select and undo
    r = await ask({ op: 'select', ids: [rid] });
    expect((await skin()).selection).toEqual([rid]);
    r = await ask({ op: 'undo', steps: 1 });
    expect(r.result).toEqual({ undone: 1 });
    s = await skin();
    expect(s.doc.layers).toEqual([]);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 30_000);

  it('Skin text layers: T places a text and typing fills it; the fonts come from the host; the Text section sets size; the font picker tries and goes back; an empty text is dropped; a missing font is drawn in a stand-in and said', async () => {
    type V = { __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number]; skinSample(u: number, v: number): { color: number[] } } };
    type T = { id: string; name: string; type: string; text: string; size: number; font: { family: string; style: string }; box: { x: number; y: number; w: number; h: number } };
    type Skin = { doc: { height: number; layers: T[] }; selection: string[]; undo: number; tool: string; text: { typing?: string; faces: number; problems: Array<{ kind: string }> } };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const settle = async () => {
      for (let i = 0; i < 40 && h.fromWebview.filter((m) => m.type === 'skin/fonts' || m.type === 'skin/fontData').length > replies.length; i++) await h.page.waitForTimeout(25);
      await Promise.all(replies);
      await h.nextFrames(2);
    };
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await settle();
    let s = await skin();
    // the font list was asked for when Skin mode opened
    expect(h.fromWebview.some((m) => m.type === 'skin/fonts')).toBe(true);
    expect(s.text.faces).toBe(1);
    // T, click, type: a text layer named after its text, typed in a box over the skin
    await h.page.keyboard.press('t');
    expect((await skin()).tool).toBe('text');
    const undo0 = s.undo;
    const [x, y] = await at(0.5, 0.5);
    await h.page.mouse.click(x, y);
    await h.page.waitForFunction(() => document.activeElement?.classList.contains('skinTextBox'));
    await h.page.keyboard.type('POLITI');
    await settle();
    s = await skin();
    expect(s.text.typing).toBe(s.doc.layers[0]!.id);
    expect(s.doc.layers[0]).toMatchObject({ type: 'text', text: 'POLITI', name: 'POLITI', font: { family: 'Arial', style: 'Bold' } });
    await h.page.keyboard.press('Escape');
    await settle();
    s = await skin();
    expect(await h.page.locator('.skinTextBox').count()).toBe(0);
    expect(s.text.typing).toBeUndefined();
    expect(s.undo).toBe(undo0 + 1);
    // the new text took the default font (Arial Bold): this test computer's list has only TestFace, so it is a stand-in
    expect(s.text.problems).toEqual([expect.objectContaining({ kind: 'missing' })]);
    const t = s.doc.layers[0]!;
    expect(t.box.w).toBeGreaterThan(0);
    expect(t.box.h).toBeCloseTo(t.size, 5);
    // the letters are drawn: something along the middle of the box differs from the empty skin (the fill colour
    // is whatever new shapes get, which earlier cases may have changed)
    const drawn = await h.page.evaluate(([bx, by, bw]) => {
      const v = (window as unknown as V).__beamngViewer;
      const empty = v.skinSample(0.02, 0.98).color;
      return Array.from({ length: 40 }, (_, i) => v.skinSample(bx! - bw! / 2 + (bw! * (i + 0.5)) / 40, by!).color).some((c) => c.some((x, k) => Math.abs(x - empty[k]!) > 8));
    }, [t.box.x, t.box.y, t.box.w]);
    expect(drawn).toBe(true);
    // the Text section: a bigger size makes a bigger box (same centre)
    expect(await h.page.locator('#secText').isVisible()).toBe(true);
    await h.page.locator('#textSize').fill(String(Math.round(t.size * s.doc.height * 2)));
    await h.page.locator('#textSize').press('Enter');
    await settle();
    let t2 = (await skin()).doc.layers[0]!;
    expect(t2.size).toBeCloseTo(t.size * 2, 3);
    expect(t2.box.h).toBeCloseTo(t.box.h * 2, 3);
    expect(t2.box.x).toBeCloseTo(t.box.x, 6);
    // the font picker: TestFace tried on hover, Esc goes back to the font it had
    await h.page.click('#textFont');
    await h.page.waitForSelector('.fontPicker');
    await h.page.locator('.fontPicker .fpRow', { hasText: 'TestFace' }).hover();
    await settle();
    expect((await skin()).doc.layers[0]!.font.family).toBe('TestFace');
    await h.page.keyboard.press('Escape');
    await settle();
    expect(await h.page.locator('.fontPicker').count()).toBe(0);
    expect((await skin()).doc.layers[0]!.font.family).toBe('Arial');
    // ...and a click keeps it: drawn in TestFace's own bytes (asked for once), nothing missing any more
    await h.page.click('#textFont');
    await h.page.locator('.fontPicker .fpRow', { hasText: 'TestFace' }).click();
    await settle();
    s = await skin();
    expect(s.doc.layers[0]!.font).toEqual({ family: 'TestFace', style: 'Bold' });
    expect(h.fromWebview.filter((m) => m.type === 'skin/fontData')).toHaveLength(1);
    expect(s.text.problems).toEqual(TEST_FONT ? [] : [expect.objectContaining({ kind: 'failed' })]);
    // a Text tool click on the text types in it again; a click elsewhere finishes
    t2 = s.doc.layers[0]!;
    await h.page.mouse.click(...(await at(t2.box.x, t2.box.y)));
    await h.page.waitForFunction(() => document.activeElement?.classList.contains('skinTextBox'));
    await h.page.keyboard.press('End');
    await h.page.keyboard.type(' 112');
    await h.page.mouse.click(...(await at(0.1, 0.9)));
    await settle();
    s = await skin();
    expect(s.doc.layers.map((l) => l.text)).toEqual(['POLITI 112']);
    // a new text left empty is dropped without an undo step
    const undo1 = s.undo;
    await h.page.mouse.click(...(await at(0.2, 0.2)));
    await h.page.waitForFunction(() => document.activeElement?.classList.contains('skinTextBox'));
    await h.page.keyboard.press('Escape');
    await settle();
    s = await skin();
    expect(s.doc.layers).toHaveLength(1);
    expect(s.undo).toBe(undo1);
  }, 30_000);

  it('Skin render PNGs (S6a): the flat skin plain and with the mask and layout, and the car from five sides, sent for the project renders folder', async () => {
    type V = { __beamngViewer: { setMode(m: string): void } };
    const next = async <T extends WebviewToHost['type']>(type: T, from: number): Promise<Extract<WebviewToHost, { type: T }>> => {
      for (let i = 0; i < 400; i++) {
        const m = h.fromWebview.slice(from).find((x) => x.type === type);
        if (m) return m as Extract<WebviewToHost, { type: T }>;
        await h.page.waitForTimeout(25);
      }
      throw new Error(`no ${type} from the webview`);
    };
    /** a rendered PNG's size and its pixels at some UVs, decoded in the browser */
    const look = async (bytes: unknown, uvs: Array<[number, number]>): Promise<{ w: number; h: number; px: number[][] }> => {
      const arr = bytes instanceof Uint8Array ? Array.from(bytes) : Object.values(bytes as Record<string, number>);
      return h.page.evaluate(
        async ([a, at]) => {
          const bmp = await createImageBitmap(new Blob([new Uint8Array(a as number[])], { type: 'image/png' }));
          const c = document.createElement('canvas');
          c.width = bmp.width;
          c.height = bmp.height;
          const ctx = c.getContext('2d')!;
          ctx.drawImage(bmp, 0, 0);
          const px = (at as Array<[number, number]>).map(([u, v]) => Array.from(ctx.getImageData(Math.min(bmp.width - 1, Math.floor(u * bmp.width)), Math.min(bmp.height - 1, Math.floor(v * bmp.height)), 1, 1).data));
          return { w: bmp.width, h: bmp.height, px };
        },
        [arr, uvs] as const,
      );
    };
    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    const lightsShown = async () => ((await h.state()) as unknown as { lightsShown: number }).lightsShown;
    // lights on in the Render tab (an earlier case may have left Skin mode on, or switched them off)
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    await h.page.locator('#showLights').evaluate((el: HTMLInputElement) => {
      if (!el.checked) el.click();
    });
    expect(await lightsShown()).toBe(1);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    // light markers are a Render-tab aid: the skin editor (and its renders) shows the car only
    expect(await lightsShown()).toBe(0);
    const doc: SkinDoc = {
      version: 1,
      name: 'police',
      vehicle: 'fixture',
      width: 1024,
      height: 512,
      background: { color: '#ffffff', metallic: 0, roughness: 0.5 },
      layers: [{ id: 'l1', name: 'red', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, material: { color: '#ff0000', metallic: 0, roughness: 0.5 } }],
    };
    await h.send({ type: 'skin/result', action: 'open', ok: true, path: 'D:/mods/police/skins/police.skin.json', doc });
    await h.nextFrames(2);
    const at = h.fromWebview.length;
    await h.page.click('#skinRender');
    // saved first (to its own file), then rendered
    const saved = await next('skin/save', at);
    expect([saved.path, saved.saveAs]).toEqual(['D:/mods/police/skins/police.skin.json', false]);
    expect(h.fromWebview.slice(at).some((m) => m.type === 'skin/render')).toBe(false);
    await h.send({ type: 'skin/result', action: 'save', ok: true, path: saved.path, doc: saved.doc });
    const r = await next('skin/render', at);
    expect(r.path).toBe('D:/mods/police/skins/police.skin.json');
    expect(r.files.map((f) => f.name)).toEqual(['police_flat.png', 'police_flat_mask.png', ...['left', 'right', 'front', 'rear', 'top'].map((v) => `police_car_${v}.png`)]);
    // the flat skin: the export's proportions; the red rectangle in the middle, white around it
    const corner: [number, number] = [0.995, 0.995];
    const flat = await look(r.files[0]!.bytes, [[0.5, 0.5], corner]);
    expect([flat.w, flat.h]).toEqual([1024, 512]);
    expect(flat.px[0]!.slice(0, 3)).toEqual([255, 0, 0]);
    expect(flat.px[1]!.slice(0, 3)).toEqual([255, 255, 255]);
    // with the mask: where no skin part lies (the sheet's far corner) the skin is darkened
    const mask = await look(r.files[1]!.bytes, [corner]);
    expect(Math.max(...mask.px[0]!.slice(0, 3))).toBeLessThan(160);
    // the car views: wide pictures with the car in them (not one flat colour)
    for (const f of r.files.slice(2)) {
      const car = await look(f.bytes, [[0.5, 0.5], [0.02, 0.02]]);
      expect([car.w, car.h]).toEqual([1280, 720]);
      expect(car.px[0]).not.toEqual(car.px[1]);
    }
    await h.send({ type: 'skin/result', action: 'render', ok: true, path: r.path, files: r.files.map((f) => `D:/mods/police/skins/police/renders/${f.name}`) });
    await h.nextFrames(1);
    expect(((await h.state()) as unknown as { skin: { note: string } }).skin.note).toMatch(/^Rendered 7 pictures to D:\/mods\/police\/skins\/police\/renders: police_flat\.png, /);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(await lightsShown()).toBe(1);
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin presets (S5): built-ins and saved presets fill the selection and new shapes; save / delete go to the host; a picture tile comes along', async () => {
    type V = { __beamngViewer: { setMode(m: string): void; skinUvScreen(u: number, v: number): [number, number] } };
    type M = { color: string; metallic: number; pattern?: { tile: string; size: number } };
    type Skin = { doc: { layers: Array<{ material: M }> }; undo: number; note: string };
    const skin = async () => ((await h.state()) as unknown as { skin: Skin }).skin;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const drag = async (a: [number, number], b: [number, number]) => {
      const [x0, y0] = await at(...a);
      const [x1, y1] = await at(...b);
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 4 });
      await h.page.mouse.up();
      await h.nextFrames(1);
    };
    const options = () => h.page.locator('#presetSelect option').allInnerTexts();

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.nextFrames(1);
    expect(await options()).toEqual(['choose…', 'Police navy (built-in)', 'Police background (built-in)', 'Reflective yellow (prism film) (built-in)']);

    // a rectangle, then the built-in film: one undo step, colour + prism pattern
    await h.page.keyboard.press('r');
    await drag([0.3, 0.3], [0.4, 0.4]);
    const undo0 = (await skin()).undo;
    await h.page.selectOption('#presetSelect', 'Reflective yellow (prism film)');
    await h.nextFrames(1);
    let s = await skin();
    let m = s.doc.layers[0]!.material;
    expect([m.color, Math.round(m.metallic * 255), m.pattern?.tile, m.pattern?.size]).toEqual(['#ffff06', 137, 'builtin:prism', 10]);
    expect(s.undo).toBe(undo0 + 1);
    expect(await h.page.isDisabled('#presetDel')).toBe(true); // built-ins can't be deleted
    // new shapes get it too
    await h.page.keyboard.press('Escape');
    await h.page.keyboard.press('r');
    await drag([0.5, 0.3], [0.6, 0.4]);
    expect((await skin()).doc.layers[1]!.material.pattern?.tile).toBe('builtin:prism');

    // save under a name: the fill goes to the host
    let from = h.fromWebview.length;
    await h.page.fill('#presetName', 'My yellow');
    await h.page.click('#presetSave');
    const save = h.fromWebview.slice(from).find((x) => x.type === 'skin/savePreset') as unknown as { preset: { name: string; material: M } };
    expect([save.preset.name, save.preset.material.color, save.preset.material.pattern?.tile]).toEqual(['My yellow', '#ffff06', 'builtin:prism']);
    // the host answers with the list; it shows after the built-ins
    await h.send({ type: 'skin/presets', presets: [{ name: 'My yellow', material: save.preset.material as never }] });
    await h.send({ type: 'skin/result', action: 'preset', ok: true, message: 'Saved preset "My yellow"' });
    await h.nextFrames(1);
    expect((await options()).slice(-1)).toEqual(['My yellow']);
    expect((await skin()).note).toBe('Saved preset "My yellow"');

    // a saved preset can be deleted
    await h.page.selectOption('#presetSelect', 'My yellow');
    expect(await h.page.isDisabled('#presetDel')).toBe(false);
    from = h.fromWebview.length;
    await h.page.click('#presetDel');
    expect(h.fromWebview.slice(from).find((x) => x.type === 'skin/deletePreset')).toEqual({ type: 'skin/deletePreset', name: 'My yellow' });

    // a preset with a picture tile this project lacks: the picture goes to the host first, then the fill uses its name
    const tilePng = Uint8Array.from(
      await h.page.evaluate(async () => {
        const c = document.createElement('canvas');
        c.width = 2;
        c.height = 2;
        c.getContext('2d')!.fillRect(0, 0, 1, 1);
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
        return Array.from(new Uint8Array(await blob!.arrayBuffer()));
      }),
    );
    const b64 = Buffer.from(tilePng).toString('base64');
    const tiled = { color: '#112233', metallic: 0.2, roughness: 0.3, pattern: { tile: 'film.png', size: 10, rotation: 0, normalize: true, to: { color: '#ffffff', metallic: 1, roughness: 1 } } };
    await h.send({ type: 'skin/presets', presets: [{ name: 'Tiled', material: tiled, tile: { file: 'film.png', base64: b64 } }] });
    await h.nextFrames(1);
    await h.page.click(`.lrow[data-id="${(await h.state() as unknown as { skin: { doc: { layers: Array<{ id: string }> } } }).skin.doc.layers[0]!.id}"]`);
    from = h.fromWebview.length;
    await h.page.selectOption('#presetSelect', 'Tiled');
    await h.nextFrames(1);
    const req = h.fromWebview.slice(from).find((x) => x.type === 'skin/pasteImages') as unknown as { images: Array<{ file: string }> };
    expect(req.images.map((i) => i.file)).toEqual(['film.png']);
    await h.send({ type: 'skin/result', action: 'pasteLayers', ok: true, renamed: { 'film.png': 'film_2.png' } });
    await h.nextFrames(3);
    m = (await skin()).doc.layers[0]!.material;
    expect([m.color, m.pattern?.tile]).toEqual(['#112233', 'film_2.png']);

    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);

  it('Skin "Edit on car" (S5): the selection\'s handles show on the car and drag there like on the flat skin', async () => {
    type H = { kind: string; index?: number; at: [number, number] };
    type V = {
      __beamngViewer: {
        setMode(m: string): void;
        skinUvScreen(u: number, v: number): [number, number];
        worldScreen(p: [number, number, number]): [number, number];
        focus(p: number[], from: number[], dist: number): void;
        skinCarHandles(): H[];
      };
    };
    type L = { id: string; points?: number[][] };
    type St = { skin: { doc: { layers: L[] }; selection: string[]; undo: number; locate: { uv?: [number, number] } }; camera: number[] };
    const state = async () => (await h.state()) as unknown as St;
    const at = (u: number, v: number) => h.page.evaluate(([a, b]) => (window as unknown as V).__beamngViewer.skinUvScreen(a!, b!), [u, v]);
    const carHandles = () => h.page.evaluate(() => (window as unknown as V).__beamngViewer.skinCarHandles());
    const dragPx = async ([x0, y0]: [number, number], [x1, y1]: [number, number]) => {
      await h.page.mouse.move(x0, y0);
      await h.page.mouse.down();
      await h.page.mouse.move(x1, y1, { steps: 8 });
      await h.nextFrames(2);
      await h.page.mouse.up();
      await h.nextFrames(2);
    };

    for (const m of MESSAGES) await h.send(m);
    await h.nextFrames(2);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('skin'));
    await h.send({ type: 'skin/result', action: 'new', ok: true, doc: null });
    await h.page.click('#skinFit');
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.focus([1, 1, 0], [1, 1, 0.6], 2));
    await h.nextFrames(2);
    // the skin UV at the cube's middle (locate), then a triangle around it on the flat skin
    const centre = await h.page.evaluate(() => (window as unknown as V).__beamngViewer.worldScreen([1, 1, 0]));
    await h.page.keyboard.down('Control');
    await h.page.mouse.click(...centre);
    await h.page.keyboard.up('Control');
    await h.nextFrames(1);
    const uv = (await state()).skin.locate.uv!;
    await h.page.keyboard.press('Escape');
    // a project with a triangle around that spot (the spot is under the side panel on the flat view here)
    const doc = (await h.state() as unknown as { skin: { doc: Record<string, unknown> } }).skin.doc;
    const tri = [[uv[0] - 0.04, uv[1] + 0.01], [uv[0] + 0.04, uv[1] + 0.01], [uv[0], uv[1] + 0.06]];
    await h.send({
      type: 'skin/result',
      action: 'open',
      ok: true,
      path: 'C:/x/tri.skin.json',
      doc: { ...doc, layers: [{ id: 'l1', name: 'Tri', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'polygon', rotation: 0, points: tri, material: { color: '#000714', metallic: 0, roughness: 0.5 } }] } as never,
    });
    await h.nextFrames(1);
    await h.page.click('.lrow[data-id="l1"]');
    await h.nextFrames(1);
    const before = (await state()).skin.doc.layers[0]!.points!;

    // off: nothing on the car
    expect(await carHandles()).toEqual([]);
    await h.page.check('#skinOnCar');
    await h.nextFrames(2);
    const hs = await carHandles();
    const points = hs.filter((x) => x.kind === 'point');
    // every point shows (the fixture's cube faces all use the same skin UVs, so a point can show on several faces)
    expect(new Set(points.map((x) => x.index))).toEqual(new Set([0, 1, 2]));
    const near = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    // the details are behind "Info"; off, the HUD keeps to one short status line
    expect(await h.page.locator('#hud').innerText()).not.toContain('handle(s) shown on the car');
    await h.page.click('#skinInfo');
    expect(await h.page.locator('#hud').innerText()).toContain('handle(s) shown on the car');
    await h.page.click('#skinInfo');

    // drag point 0 on the car: that point moves on the skin, the others stay, the camera holds still
    const cam0 = (await state()).camera;
    // point 0 on the face towards the camera (the one nearest the cube's middle on screen)
    const p0 = points.filter((x) => x.index === 0).sort((a, b) => near(a.at, centre) - near(b.at, centre))[0]!;
    // halfway towards the triangle's middle on screen (stays on the skinned part of the face)
    const pick = (i: number) => points.filter((x) => x.index === i).sort((a, b) => near(a.at, p0.at) - near(b.at, p0.at))[0]!.at;
    const mid: [number, number] = [(p0.at[0] + pick(1)[0] + pick(2)[0]) / 3, (p0.at[1] + pick(1)[1] + pick(2)[1]) / 3];
    const target: [number, number] = [(p0.at[0] + mid[0]) / 2, (p0.at[1] + mid[1]) / 2];
    await dragPx(p0.at, target);
    const s = (await state()).skin;
    const after = s.doc.layers[0]!.points!;
    expect(Math.hypot(after[0]![0]! - before[0]![0]!, after[0]![1]! - before[0]![1]!)).toBeGreaterThan(0.005);
    expect(after[1]).toEqual(before[1]);
    expect(after[2]).toEqual(before[2]);
    expect((await state()).camera).toEqual(cam0);
    // the handle follows on the car
    const moved = (await carHandles()).filter((x) => x.kind === 'point' && x.index === 0).sort((a, b) => near(a.at, target) - near(b.at, target))[0]!;
    expect(near(moved.at, target)).toBeLessThan(6);
    // one undo step
    await h.page.keyboard.press('Control+z');
    await h.nextFrames(1);
    expect((await state()).skin.doc.layers[0]!.points).toEqual(before);

    await h.page.uncheck('#skinOnCar');
    await h.nextFrames(1);
    expect(await carHandles()).toEqual([]);
    await h.page.evaluate(() => (window as unknown as V).__beamngViewer.setMode('render'));
    expect(h.problems()).toEqual([]);
  }, 60_000);
});

/** Edit focus on part /car of the fixture: node a and beam b-c on the cursor line, wheel node c attached, d mesh-bound. */
function carFocus(): EditFocusMsg {
  return {
    partName: 'car',
    partPaths: ['/car'],
    rows: { nodes: [0, 1], beams: [0, 1], triangles: [0], flexbodies: [0, 2], props: [1, 2, 3] },
    cursor: { nodes: [0], beams: [1], triangles: [], flexbodies: [2], props: [] },
    attachments: [
      { node: 2, via: ['beam'], partPath: '/car_wheel/wheel' },
      { node: 3, via: ['flexbody'], partPath: '/car_wheel/wheel' },
    ],
    attachBeams: [],
    meshGroups: ['wheelgroup'],
    locked: [],
  };
}
