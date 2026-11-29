// End to end on real data: the extension's host pipeline (runVehicleView) feeding the real webview
// bundle in a browser, textures included. Skipped unless BEAMNG_GAME_PATH is set (+ a browser).
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { MaterialIndex } from '../../src/material/MaterialIndex';
import { MeshIndex } from '../../src/mesh/MeshIndex';
import { PROTOCOL_VERSION, type HostToWebview } from '../../src/protocol/messages';
import type { LoadedVehicle } from '../../src/jbeam/loadVehicle';
import { computeFocus } from '../../src/scene/focus';
import { runVehicleView } from '../../src/scene/runVehicleView';
import { SceneAssets } from '../../src/scene/SceneAssets';
import { LooseDirSource } from '../../src/vfs/LooseDirSource';
import { mountSources, type MountResult } from '../../src/vfs/mountSources';
import { findBrowser, WebviewHarness } from './harness';

const GAME = process.env.BEAMNG_GAME_PATH;
const MOD = process.env.BEAMNG_MOD_PATH;

const CASES: Array<{ model: string; config?: string; needsMod?: boolean }> = [
  { model: 'etk800', config: '/vehicles/etk800/854_politi_patrol_A.pc', needsMod: true },
  { model: 'etk800' },
  { model: 'vivace', needsMod: true },
];

describe.skipIf(!GAME || !findBrowser())('webview with real vehicles', () => {
  let r: MountResult;
  let ctx: { vfs: MountResult['vfs']; index: PartIndex; meshIndex: MeshIndex; materialIndex: MaterialIndex };
  beforeAll(async () => {
    r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: MOD ? [MOD] : [] });
    const temp = MOD ? path.resolve(MOD, '../../../temp') : undefined;
    const shapeCache = temp ? await LooseDirSource.open(temp, 'cache', -1, 'vehicles') : undefined;
    ctx = { vfs: r.vfs, index: new PartIndex(r.vfs), meshIndex: new MeshIndex(r.vfs, shapeCache), materialIndex: new MaterialIndex(r.vfs) };
  }, 60_000);
  afterAll(() => r?.vfs.dispose());

  for (const c of CASES) {
    it.skipIf(c.needsMod && !MOD)(`${c.model} ${c.config ?? '(defaults)'}`, async () => {
      const h = await WebviewHarness.open();
      try {
        const assets = new SceneAssets(ctx.vfs, ctx.meshIndex, ctx.materialIndex);
        const pending: Promise<void>[] = [];
        h.handle((m) => {
          if (m.type === 'texture/request') {
            pending.push(assets.texture(m.vpath).then((texture) => h.send({ type: 'texture/data', texture })));
          }
        });
        const msgs: HostToWebview[] = [
          { type: 'vehicle/show', version: PROTOCOL_VERSION, vehicle: { model: c.model, config: c.config, configCount: 0, jbeamCount: 0, sources: [] } },
        ];
        const hostLog: string[] = [];
        let loaded: LoadedVehicle | undefined;
        await runVehicleView(ctx, c.model, c.config, { post: (m) => msgs.push(m), log: (l) => hostLog.push(l), loaded: (v) => (loaded = v) }, assets);
        for (const m of msgs) await h.send(m);
        await h.waitFor('s.meshStatus !== ""', 60_000);
        // wait for texture round trips to settle
        for (let i = 0; i < 20 && pending.length; i++) {
          const n = pending.length;
          await Promise.all(pending);
          await h.page.waitForTimeout(250);
          if (pending.length === n) break;
        }
        const s = await h.state();
        const shot = await h.screenshot(`${c.model}-${path.basename(c.config ?? 'defaults')}.png`);
        if (c.config?.includes('politi')) {
          // close-ups for checking prop placement against the game
          for (const [name, p, from, d] of [
            ['spotlight-side', [0, 0.07, 1.45], [-1, 0.2, 0.3], 0.6],
            ['spotlight-front', [0, 0.07, 1.45], [0, -1, 0.35], 0.6],
          ] as const) {
            await h.page.evaluate(
              ([pp, ff, dd]) => (window as unknown as { __beamngViewer: { focus(a: unknown, b: unknown, c: unknown): void } }).__beamngViewer.focus(pp, ff, dd),
              [p, from, d] as const,
            );
            await h.page.waitForTimeout(200);
            await h.screenshot(`${c.model}-${name}.png`);
          }
          // PBR layer views on the whole car (front three-quarter)
          await h.page.evaluate(() =>
            (window as unknown as { __beamngViewer: { focus(a: unknown, b: unknown, c: unknown): void } }).__beamngViewer.focus([0, 0, 0.8], [0.8, -1, 0.5], 5.5),
          );
          for (const layer of ['normal', 'roughness', 'metallic', 'ao', 'emissive', 'uv', 'lit', 'full']) {
            await h.page.evaluate((l) => (window as unknown as { __beamngViewer: { setLayer(x: string): void } }).__beamngViewer.setLayer(l), layer);
            for (let i = 0; i < 40; i++) {
              const n = pending.length;
              await Promise.all(pending);
              await h.page.waitForTimeout(150);
              if (pending.length === n) break;
            }
            await h.nextFrames(2);
            await h.screenshot(`${c.model}-layer-${layer}.png`);
          }
          expect(h.problems()).toEqual([]);

          // skin editor: layout lines over the current skin (reference) must line up
          await h.page.evaluate(() => (window as unknown as { __beamngViewer: { setMode(m: string): void } }).__beamngViewer.setMode('skin'));
          for (let i = 0; i < 60; i++) {
            const n = pending.length;
            await Promise.all(pending);
            await h.page.waitForTimeout(200);
            if (pending.length === n) break;
          }
          await h.page.click('#gRef');
          await h.page.locator('#gRefOpacity').evaluate((el: HTMLInputElement) => {
            el.value = '100';
            el.dispatchEvent(new Event('input'));
          });
          await h.nextFrames(3);
          const sk = ((await h.state()) as unknown as { skin: { materials: string[]; view?: { coverage: number; masks: number; maskLoaded: boolean; maskUVs: number[] } } }).skin;
          console.log('skin mode:', JSON.stringify(sk).slice(0, 400));
          if (sk.materials.length > 0) {
            // the mask is baked through every skin-material triangle group, each mask file loads
            expect(sk.view!.coverage).toBeGreaterThan(0);
            if (sk.view!.masks > 0) expect(sk.view!.maskLoaded).toBe(true);
          }
          await h.screenshot(`${c.model}-skin-reference.png`);
          await h.page.click('#gRef');
          // locate: Ctrl+click the middle of the flat skin -> spots on the car (runs over every skin triangle)
          if (sk.materials.length > 0) {
            const flat = (await h.page.locator('#flat').boundingBox())!;
            await h.page.keyboard.down('Control');
            await h.page.mouse.click(flat.x + flat.width / 2, flat.y + flat.height / 2);
            await h.page.keyboard.up('Control');
            await h.nextFrames(1);
            const loc = ((await h.state()) as unknown as { skin: { locate: { note: string; car: number[][]; ms: number } } }).skin.locate;
            console.log(`locate lookup ${loc.ms.toFixed(1)} ms:`, loc.note);
            expect(loc.note).toContain('📍 Skin');
          }
          await h.page.evaluate(() => (window as unknown as { __beamngViewer: { setMode(m: string): void } }).__beamngViewer.setMode('render'));

          // collision / aero triangles over the whole car
          await h.page.click('#showTris');
          await h.nextFrames(2);
          await h.screenshot(`${c.model}-triangles.png`);
          await h.page.click('#showTris');

          // edit mode on the roof spotlight: cursor on its first node row, as the extension would send it
          const ref = PartIndex.getPart('etk800_politi_spotlight', loaded!.namespaces)!;
          const text = (await ctx.vfs.read(ref.vpath)).toString('utf8');
          const offset = text.indexOf('["', text.indexOf('"nodes"', ref.start) + 10);
          const cursor = { vpath: ref.vpath, offset, line: text.slice(0, offset).split('\n').length - 1 };
          const { focus, note } = computeFocus(loaded!, cursor);
          expect(note).toBeUndefined();
          expect(focus!.rows.nodes.length).toBeGreaterThan(0);
          expect(focus!.attachments.length).toBeGreaterThan(0);
          await h.page.evaluate(() => (window as unknown as { __beamngViewer: { setEditMode(on: boolean): void } }).__beamngViewer.setEditMode(true));
          await h.send({ type: 'edit/focus', focus, pinned: false });
          await h.page.evaluate(() =>
            (window as unknown as { __beamngViewer: { focus(a: unknown, b: unknown, c: unknown): void } }).__beamngViewer.focus([0, 0, 0.8], [0.8, -1, 0.5], 5.5),
          );
          await h.nextFrames(2);
          await h.screenshot(`${c.model}-edit-car.png`);
          await h.page.evaluate(() => (window as unknown as { __beamngViewer: { frameFocus(): void } }).__beamngViewer.frameFocus());
          await h.nextFrames(2);
          await h.screenshot(`${c.model}-edit-spotlight.png`);
          const e = ((await h.state()) as unknown as { edit: { hud: string } }).edit;
          console.log(`edit mode HUD:\n${e.hud}`);
          expect(h.problems()).toEqual([]);
        }
        console.log(`${c.model} ${c.config ?? '(defaults)'}: ${JSON.stringify(s.counts)} nodes ${s.visibleNodes}; textures ${pending.length}; screenshot ${shot}`);
        const warns = h.fromWebview.filter((m) => m.type === 'log' && m.level === 'warn').map((m) => (m as { message: string }).message);
        if (warns.length) console.log('  webview warnings:', warns.slice(0, 5));
        expect(h.problems()).toEqual([]);
        expect(s.loaded).toBe(true);
        expect(s.counts.flexbodies).toBeGreaterThan(20);
      } finally {
        await h.close();
      }
    }, 180_000);
  }
});
