/**
 * The host side of one viewer: resolve the vehicle, then post every message the webview needs.
 * No vscode import, so tests run exactly this code and replay its messages into the real webview
 * bundle in a browser (test/e2e).
 */
import { parsePc, type VehicleConfig } from '../config/PcFile';
import type { PartIndex } from '../jbeam/index/PartIndex';
import { loadVehicle, type LoadedVehicle } from '../jbeam/loadVehicle';
import type { MaterialIndex } from '../material/MaterialIndex';
import type { MeshIndex } from '../mesh/MeshIndex';
import { PROTOCOL_VERSION, type DiagnosticMsg, type HostToWebview, type MaterialMsg } from '../protocol/messages';
import type { VirtualFS } from '../vfs/VirtualFS';
import { buildVehicleMessage } from './buildWireframe';
import { SceneAssets } from './SceneAssets';

export interface ViewContext {
  vfs: VirtualFS;
  index: PartIndex;
  meshIndex: MeshIndex;
  materialIndex: MaterialIndex;
}

export interface ViewSink {
  post(msg: HostToWebview): void;
  log(line: string): void;
  /** The resolved vehicle, before any message is posted (edit mode computes focus from it). */
  loaded?(v: LoadedVehicle): void;
}

/** Loads the vehicle and posts vehicle/loaded, mesh/data…, materials, meshes/done. Returns the assets (textures are served on request). */
export async function runVehicleView(
  ctx: ViewContext,
  model: string,
  config: string | undefined,
  sink: ViewSink,
  /** Pass one in when texture requests must be answered while this is still running. */
  assets = new SceneAssets(ctx.vfs, ctx.meshIndex, ctx.materialIndex),
  /** Set for a live reload (the webview keeps its view state). */
  reload?: { changed: string[] },
): Promise<SceneAssets> {
  let pc: VehicleConfig = {};
  if (config) {
    const parsed = parsePc((await ctx.vfs.read(config)).toString('utf8'));
    for (const e of parsed.errors) sink.log(`WARN ${config}: ${e}`);
    pc = parsed.config;
  }
  const loaded = await loadVehicle(ctx.index, model, pc);
  sink.loaded?.(loaded);
  const counts = loaded.assembled ? `${loaded.assembled.nodes.size} nodes, ${loaded.assembled.beams.length} beams` : 'nothing assembled';
  sink.log(`Loaded ${model} ${config ?? '(defaults)'}: ${counts} ${JSON.stringify(loaded.timings)}`);
  for (const d of loaded.diagnostics.list) {
    if (d.severity !== 'info') sink.log(`  ${d.severity.toUpperCase()} ${d.message}${d.src ? ` @ ${d.src.vpath}:${d.src.line + 1}` : ''}`);
  }

  // meshes: resolve names, send the vehicle, then stream geometry + materials
  const flexbodies = loaded.assembled?.flexbodies ?? [];
  const props = loaded.assembled?.props ?? [];
  const prepDiags = await assets.prepare(model);
  if (loaded.assembled) assets.setGlowMap(loaded.assembled.glowMap);
  assets.setSkins(loaded.skins);
  if (loaded.skins.length) sink.log(`Skins: ${loaded.skins.map((s) => `${s.slot}.${s.name} (${s.partName})`).join(', ')}`);
  const resolved = assets.resolveFlexbodies(flexbodies);
  const resolvedProps = assets.resolveFlexbodies(props);
  for (const [k, r] of resolvedProps.refs) resolved.refs.set(k, r);
  const data = buildVehicleMessage(loaded, {
    meshKeys: resolved.keys,
    propMeshKeys: resolvedProps.keys,
    paints: pc.paints,
    extraDiagnostics: [...prepDiags, ...resolved.diagnostics, ...resolvedProps.diagnostics],
  });
  tagOrigins(ctx.vfs, data.diagnostics);
  sink.post({ type: 'vehicle/loaded', version: PROTOCOL_VERSION, reload, data });

  const t0 = Date.now();
  const diags: DiagnosticMsg[] = [];
  const slots = await assets.loadMeshes(resolved.refs, (mesh) => sink.post({ type: 'mesh/data', mesh }), diags);
  for (const fb of [...flexbodies, ...props]) for (const [, to] of fb.materialOverride) slots.add(to);
  const materials: Record<string, MaterialMsg | null> = {};
  for (const s of slots) materials[s] = assets.material(s);
  sink.post({ type: 'materials', materials });
  diags.push(...assets.materialDiagnostics(slots));
  const millis = Date.now() - t0;
  tagOrigins(ctx.vfs, diags);
  sink.post({ type: 'meshes/done', diagnostics: diags, millis });
  sink.log(`Meshes: ${resolved.refs.size} unique for ${flexbodies.length} flexbodies + ${props.length} props, ${slots.size} material slots, ${millis} ms`);
  for (const d of [...prepDiags, ...resolved.diagnostics, ...resolvedProps.diagnostics, ...diags]) {
    if (d.severity !== 'info') sink.log(`  ${d.severity.toUpperCase()} ${d.message}`);
  }
  await ctx.meshIndex.saveCache().catch(() => undefined);
  return assets;
}

/** Mark each diagnostic as coming from the game install or from a mod (for the Problems "only my mod" filter). */
export function tagOrigins(vfs: { resolve(vpath: string): { source: { kind: string } } | undefined }, diags: DiagnosticMsg[]): void {
  for (const d of diags) {
    if (!d.src?.vpath) continue;
    const kind = vfs.resolve(d.src.vpath)?.source.kind;
    if (kind) d.origin = kind === 'game' ? 'game' : 'mod';
  }
}
