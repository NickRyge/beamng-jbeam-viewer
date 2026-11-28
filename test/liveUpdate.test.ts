// Live structure updates: unsaved editor text (OverlaySource) -> runVehicleUpdate -> vehicle/update.
import { describe, expect, it } from 'vitest';
import { PartIndex } from '../src/jbeam/index/PartIndex';
import { MaterialIndex } from '../src/material/MaterialIndex';
import { MeshIndex } from '../src/mesh/MeshIndex';
import type { HostToWebview } from '../src/protocol/messages';
import { planReload } from '../src/scene/reload';
import { runVehicleUpdate, runVehicleView, type SentAssets } from '../src/scene/runVehicleView';
import { SceneAssets } from '../src/scene/SceneAssets';
import { OverlaySource } from '../src/vfs/OverlaySource';
import { VirtualFS } from '../src/vfs/VirtualFS';
import { CAR, VPATH } from './helpers/fixtureCar';
import { MemorySource } from './helpers/MemorySource';

async function setup() {
  const overlay = new OverlaySource();
  const vfs = new VirtualFS([new MemorySource('game', 'game', 0, { 'vehicles/car/car.jbeam': CAR }), overlay]);
  const ctx = { vfs, index: new PartIndex(vfs), meshIndex: new MeshIndex(vfs), materialIndex: new MaterialIndex(vfs) };
  const msgs: HostToWebview[] = [];
  let sent: SentAssets | undefined;
  const sink = { post: (m: HostToWebview) => msgs.push(m), log: () => undefined, sent: (s: SentAssets) => (sent = s) };
  const assets = new SceneAssets(ctx.vfs, ctx.meshIndex, ctx.materialIndex);
  await runVehicleView(ctx, 'car', undefined, sink, assets);
  /** Type into the "editor": overlay the file, then update like the extension does. */
  const edit = async (text: string) => {
    overlay.set(VPATH, text, 'C:/mod/vehicles/car/car.jbeam');
    ctx.index.invalidate(VPATH);
    msgs.length = 0;
    return runVehicleUpdate(ctx, 'car', undefined, sink, assets, sent!, [VPATH]);
  };
  return { overlay, vfs, msgs, edit };
}

const nodePos = (m: HostToWebview, id: string) => {
  if (m.type !== 'vehicle/update') throw new Error(m.type);
  const wf = m.data.wireframe!;
  const i = wf.nodeIds.indexOf(id);
  return wf.nodePos.slice(3 * i, 3 * i + 3);
};

describe('live structure updates', () => {
  it('unsaved text moves a node without reloading meshes', async () => {
    const { msgs, edit } = await setup();
    const r = await edit(CAR.replace('["r2", 1, 0, 1]', '["r2", 1.5, 0, 1]'));
    expect(r.kind).toBe('updated');
    expect(msgs.map((m) => m.type)).toEqual(['vehicle/update']);
    expect(nodePos(msgs[0]!, 'r2')).toEqual([1.5, 0, 1]);
    // adding a node is a structure change too
    const r2 = await edit(CAR.replace('["r2", 1, 0, 1],', '["r2", 1, 0, 1],\n    ["r3", 2, 0, 1],'));
    expect(r2.kind).toBe('updated');
    expect(nodePos(msgs[0]!, 'r3')).toEqual([2, 0, 1]);
  });

  it('a syntax error keeps the last good version and says where', async () => {
    const { msgs, edit } = await setup();
    const r = await edit(CAR.replace('["r2", 1, 0, 1],', '["r2", 1, 0, 1'));
    expect(r.kind).toBe('syntax');
    if (r.kind === 'syntax') expect(r.line).toBeGreaterThan(20);
    expect(msgs).toEqual([]);
  });

  it('closing the editor (overlay removed) shows the file on disk again', async () => {
    const { overlay, vfs } = await setup();
    overlay.set(VPATH, 'x', 'C:/mod/vehicles/car/car.jbeam');
    expect((await vfs.read(VPATH)).toString()).toBe('x');
    expect(vfs.resolve(VPATH)!.source.absPath?.(VPATH)).toBe('C:/mod/vehicles/car/car.jbeam');
    expect(overlay.set(VPATH, 'x')).toBe(false); // unchanged text: no update
    expect(overlay.delete(VPATH)).toBe(true);
    expect((await vfs.read(VPATH)).toString()).toBe(CAR);
  });

  it('reload plan: only .jbeam content changes are structure-only', () => {
    expect(planReload([{ vpath: '/vehicles/car/a.jbeam', type: 'change' }]).structureOnly).toBe(true);
    expect(planReload([{ vpath: '/vehicles/car/a.jbeam', type: 'change' }, { vpath: '/vehicles/car/a.pc', type: 'change' }]).structureOnly).toBe(false);
    expect(planReload([{ vpath: '/vehicles/car/main.materials.json', type: 'change' }]).structureOnly).toBe(false);
    expect(planReload([{ vpath: '/vehicles/car/new.jbeam', type: 'create' }]).structureOnly).toBe(false);
  });
});
