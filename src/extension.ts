import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildVehicleCatalog, type VehicleEntry } from './catalog/VehicleCatalog';
import { VehiclesTree } from './catalog/VehiclesTree';
import { PartIndex, type NamespaceIndex } from './jbeam/index/PartIndex';
import { JsonFileSkimCache, MemoryCache, MemorySkimCache, type SkimCache } from './jbeam/index/SkimCache';
import type { NamespaceSummary } from './protocol/messages';
import { LooseDirSource } from './vfs/LooseDirSource';
import { mountSources, type MountResult } from './vfs/mountSources';
import { normalizeVPath } from './vfs/vpath';
import { parsePc, type VehicleConfig } from './config/PcFile';
import { loadVehicle } from './jbeam/loadVehicle';
import { buildVehicleMessage } from './scene/buildWireframe';
import { IndexProblems } from './viewer/problems';
import { revealSrc, VFS_SCHEME, VfsDocumentProvider } from './viewer/reveal';
import { JsonFileCache, type KeyedCache } from './jbeam/index/SkimCache';
import { MeshIndex, MESH_CACHE_VERSION } from './mesh/MeshIndex';
import { MaterialIndex } from './material/MaterialIndex';
import { SceneAssets } from './scene/SceneAssets';
import type { DiagnosticMsg, MaterialMsg } from './protocol/messages';
import { ViewerPanel } from './viewer/ViewerPanel';

interface Mounted extends MountResult {
  catalog: VehicleEntry[];
  index: PartIndex;
  meshIndex: MeshIndex;
  materialIndex: MaterialIndex;
}

let meshCache: Promise<KeyedCache<string[]>>;

function userFolder(): string {
  const configured = vscode.workspace.getConfiguration('beamngViewer').get<string>('userFolder');
  return configured || path.join(process.env.LOCALAPPDATA ?? '', 'BeamNG', 'BeamNG.drive', 'current');
}

/** The game's compiled-shape cache (<userFolder>/temp/vehicles/**.cdae), used for mod .dae files. */
async function openShapeCache(): Promise<LooseDirSource | undefined> {
  const temp = path.join(userFolder(), 'temp');
  try {
    return await LooseDirSource.open(temp, 'cache', -1, 'vehicles');
  } catch {
    return undefined;
  }
}

let log: vscode.OutputChannel;
let problems: IndexProblems;
let tree: VehiclesTree;
let skimCache: Promise<SkimCache>;
/** Mounted lazily on first use; reset when settings, workspace folders or the file set change. */
let mounted: Promise<Mounted> | undefined;

function getMount(): Promise<Mounted> {
  if (!mounted) {
    const cfg = vscode.workspace.getConfiguration('beamngViewer');
    mounted = Promise.all([
      mountSources({
        gamePath: cfg.get<string>('gamePath') || undefined,
        extraMods: cfg.get<string[]>('extraMods') ?? [],
        workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
      }),
      skimCache,
      meshCache,
      openShapeCache(),
    ]).then(([r, cache, mcache, shapeCache]) => {
      log.appendLine(`Mounted ${r.vfs.getSources().length} sources in ${r.millis} ms (game: ${r.gamePath ?? 'not found'})`);
      log.appendLine(`Shape cache: ${shapeCache ? `${shapeCache.id} (${shapeCache.fileCount} files)` : 'not found'}`);
      for (const w of r.warnings) log.appendLine(`WARN ${w}`);
      if (r.warnings.length) void vscode.window.showWarningMessage(`BeamNG Viewer: ${r.warnings[0]}`);
      const m: Mounted = {
        ...r,
        catalog: buildVehicleCatalog(r.vfs),
        index: new PartIndex(r.vfs, cache),
        meshIndex: new MeshIndex(r.vfs, shapeCache, mcache),
        materialIndex: new MaterialIndex(r.vfs),
      };
      void indexWorkspaceNamespaces(m);
      return m;
    });
  }
  return mounted;
}

function resetMount(): void {
  void mounted?.then((r) => r.vfs.dispose());
  mounted = undefined;
  problems?.clear();
  tree?.refresh();
}

function summarize(ns: NamespaceIndex): NamespaceSummary {
  const errors = ns.diagnostics.filter((d) => d.severity === 'error').length;
  return {
    namespace: ns.namespace,
    files: ns.fileCount,
    parts: ns.parts.size,
    rejected: ns.rejected.size,
    errors,
    warnings: ns.diagnostics.length - errors,
    millis: ns.millis,
    cacheHits: ns.cacheHits,
  };
}

/** Index namespaces, log them, publish problems, persist the skim cache. */
async function indexNamespaces(m: Mounted, names: string[]): Promise<NamespaceIndex[]> {
  const result = await Promise.all(names.map((n) => m.index.namespace(n)));
  for (const ns of result) {
    const s = summarize(ns);
    log.appendLine(
      `Indexed ${s.namespace}: ${s.parts} parts in ${s.files} files, ${s.rejected} rejected, ${s.errors} errors, ${s.warnings} warnings (${s.millis} ms, ${s.cacheHits} cached)`,
    );
    for (const d of ns.diagnostics) {
      log.appendLine(`  ${d.severity.toUpperCase()} ${d.vpath}:${d.line + 1}:${d.col + 1} [${d.source.label}] ${d.message}`);
    }
    problems.update(ns);
  }
  await m.index.saveCache().catch((e) => log.appendLine(`WARN could not save index cache: ${String(e)}`));
  return result;
}

/** In the background, index every vehicle namespace the workspace mod touches (+ common) so Problems fills in. */
async function indexWorkspaceNamespaces(m: Mounted): Promise<void> {
  const wsLabels = new Set(m.vfs.getSources().filter((s) => s.kind === 'workspace').map((s) => s.label));
  if (!wsLabels.size) return;
  const models = m.catalog.filter((v) => v.sources.some((s) => wsLabels.has(s))).map((v) => v.model);
  try {
    await indexNamespaces(m, [...models, 'common']);
  } catch (e) {
    log.appendLine(`ERROR indexing workspace: ${String(e)}`);
  }
}

/** Open a viewer panel for `model`, using parts config `config` (VPath) or slot defaults. */
async function openViewer(context: vscode.ExtensionContext, model: string, config?: string): Promise<void> {
  const m = await getMount();
  const v = m.catalog.find((c) => c.model.toLowerCase() === model.toLowerCase());
  if (!v) {
    void vscode.window.showErrorMessage(`BeamNG Viewer: vehicle "${model}" not found in any loaded source.`);
    return;
  }
  log.appendLine(`Open ${v.model} ${config ?? '(slot defaults)'}`);
  const assets = new SceneAssets(m.vfs, m.meshIndex, m.materialIndex);
  const panel = new ViewerPanel(context.extensionUri, log, v.model, {
    onReveal: (src) => {
      revealSrc(m.vfs, src).catch((e) => log.appendLine(`ERROR reveal: ${String(e)}`));
    },
    onTextureRequest: (vpath) => {
      void assets.texture(vpath).then((texture) => {
        if (texture.kind === 'error') log.appendLine(`WARN texture ${vpath}: ${texture.message}`);
        panel.post({ type: 'texture/data', texture });
      });
    },
  });
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: `BeamNG: loading ${v.model}…` },
      async () => {
        const index = await indexNamespaces(m, [v.model, 'common']);
        panel.show({
          model: v.model,
          config,
          configCount: v.configs.length,
          jbeamCount: v.jbeamCount,
          sources: v.sources,
          index: index.map(summarize),
        });
        let pc: VehicleConfig = {};
        if (config) {
          const parsed = parsePc((await m.vfs.read(config)).toString('utf8'));
          for (const e of parsed.errors) log.appendLine(`WARN ${config}: ${e}`);
          pc = parsed.config;
        }
        const loaded = await loadVehicle(m.index, v.model, pc);
        const counts = loaded.assembled ? `${loaded.assembled.nodes.size} nodes, ${loaded.assembled.beams.length} beams` : 'nothing assembled';
        log.appendLine(`Loaded ${v.model} ${config ?? '(defaults)'}: ${counts} ${JSON.stringify(loaded.timings)}`);
        for (const d of loaded.diagnostics.list) {
          if (d.severity === 'info') continue;
          log.appendLine(`  ${d.severity.toUpperCase()} ${d.message}${d.src ? ` @ ${d.src.vpath}:${d.src.line + 1}` : ''}`);
        }
        // flexbody meshes: resolve names, send the vehicle, then stream geometry + materials
        const flexbodies = loaded.assembled?.flexbodies ?? [];
        const prepDiags = await assets.prepare(v.model);
        if (loaded.assembled) assets.setGlowMap(loaded.assembled.glowMap);
        const props = loaded.assembled?.props ?? [];
        const resolved = assets.resolveFlexbodies(flexbodies);
        const resolvedProps = assets.resolveFlexbodies(props);
        for (const [k, r] of resolvedProps.refs) resolved.refs.set(k, r);
        panel.loaded(
          buildVehicleMessage(loaded, {
            meshKeys: resolved.keys,
            propMeshKeys: resolvedProps.keys,
            paints: pc.paints,
            extraDiagnostics: [...prepDiags, ...resolved.diagnostics, ...resolvedProps.diagnostics],
          }),
        );

        const t0 = Date.now();
        const diags: DiagnosticMsg[] = [];
        const slots = await assets.loadMeshes(resolved.refs, (mesh) => panel.post({ type: 'mesh/data', mesh }), diags);
        for (const fb of [...flexbodies, ...props]) for (const [, to] of fb.materialOverride) slots.add(to);
        const materials: Record<string, MaterialMsg | null> = {};
        for (const s of slots) materials[s] = assets.material(s);
        panel.post({ type: 'materials', materials });
        diags.push(...assets.materialDiagnostics(slots));
        const millis = Date.now() - t0;
        panel.post({ type: 'meshes/done', diagnostics: diags, millis });
        log.appendLine(
          `Meshes: ${resolved.refs.size} unique for ${flexbodies.length} flexbodies + ${props.length} props, ${slots.size} material slots, ${millis} ms`,
        );
        for (const d of [...prepDiags, ...resolved.diagnostics, ...resolvedProps.diagnostics, ...diags]) {
          if (d.severity !== 'info') log.appendLine(`  ${d.severity.toUpperCase()} ${d.message}`);
        }
        await m.meshIndex.saveCache().catch(() => undefined);
      },
    );
  } catch (e) {
    log.appendLine(`ERROR loading ${v.model}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    panel.error(e instanceof Error ? e.message : String(e));
  }
}

async function pickVehicle(context: vscode.ExtensionContext): Promise<void> {
  const m = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: 'BeamNG: loading sources…' },
    () => getMount(),
  );
  const modelPick = await vscode.window.showQuickPick(
    m.catalog.map((v) => ({ label: v.model, description: `${v.configs.length} configs`, detail: v.sources.join(', '), v })),
    { placeHolder: `Pick a vehicle (${m.catalog.length} found)`, matchOnDetail: true },
  );
  if (!modelPick) return;
  const v = modelPick.v;
  const cfgPick = await vscode.window.showQuickPick(
    [{ label: '(slot defaults)', vpath: undefined as string | undefined }].concat(
      v.configs.map((c) => ({ label: c.slice(c.lastIndexOf('/') + 1), vpath: c })),
    ),
    { placeHolder: `Parts config for ${v.model}` },
  );
  if (!cfgPick) return;
  await openViewer(context, v.model, cfgPick.vpath);
}

/** "Render" button on an open .pc file: derive model + VPath from its disk path (…/vehicles/<model>/x.pc). */
async function renderPcFile(context: vscode.ExtensionContext, uri?: vscode.Uri): Promise<void> {
  const target = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (!target) return;
  const m = /[\\/](vehicles[\\/]([^\\/]+)[\\/][^\\/]+\.pc)$/i.exec(target.fsPath);
  if (!m) {
    void vscode.window.showErrorMessage('BeamNG Viewer: a .pc must sit in a vehicles/<model>/ folder.');
    return;
  }
  await openViewer(context, m[2]!, '/' + m[1]!.replace(/\\/g, '/'));
}

async function showSources(): Promise<void> {
  const m = await getMount();
  log.appendLine('--- Sources (highest priority first) ---');
  for (const s of m.vfs.getSources()) {
    log.appendLine(`[${s.kind} p=${s.priority}] ${s.label}  (${s.fileCount} files)  ${s.id}`);
  }
  log.show(true);
}

/** A jbeam on disk changed: re-index its namespace (content changes are picked up via fingerprints). */
async function onJbeamChanged(uri: vscode.Uri): Promise<void> {
  if (!mounted) return;
  const m = await mounted;
  for (const s of m.vfs.getSources()) {
    if (!(s instanceof LooseDirSource)) continue;
    const rel = path.relative(s.id, uri.fsPath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const vpath = normalizeVPath(rel);
    if (!s.has(vpath) || !/^\/vehicles\/[^/]+\//i.test(vpath)) continue;
    m.index.invalidate(vpath);
    await indexNamespaces(m, [vpath]);
    return;
  }
}

export function activate(context: vscode.ExtensionContext): void {
  log = vscode.window.createOutputChannel('BeamNG Viewer');
  log.appendLine('BeamNG Viewer activated');
  problems = new IndexProblems();
  const cacheFile = path.join(context.globalStorageUri.fsPath, 'skim-cache.json');
  skimCache = JsonFileSkimCache.load(cacheFile).catch(() => new MemorySkimCache());
  meshCache = JsonFileCache.load<string[]>(path.join(context.globalStorageUri.fsPath, 'mesh-cache.json'), MESH_CACHE_VERSION).catch(
    () => new MemoryCache<string[]>(),
  );
  tree = new VehiclesTree(async () => {
    const m = await getMount();
    const workspaceLabels = new Set(m.vfs.getSources().filter((s) => s.kind === 'workspace').map((s) => s.label));
    return { catalog: m.catalog, workspaceLabels };
  });

  const watcher = vscode.workspace.createFileSystemWatcher('**/*.jbeam');
  context.subscriptions.push(
    log,
    problems,
    watcher,
    watcher.onDidChange((u) => void onJbeamChanged(u)),
    // file set changed: listings are stale, remount
    watcher.onDidCreate(() => resetMount()),
    watcher.onDidDelete(() => resetMount()),
    vscode.window.registerTreeDataProvider('beamngViewer.vehicles', tree),
    vscode.workspace.registerTextDocumentContentProvider(
      VFS_SCHEME,
      new VfsDocumentProvider(async () => (await getMount()).vfs),
    ),
    vscode.commands.registerCommand('beamngViewer.pickVehicle', () => pickVehicle(context)),
    vscode.commands.registerCommand('beamngViewer.open', (model: string, config?: string) =>
      openViewer(context, model, config),
    ),
    vscode.commands.registerCommand('beamngViewer.renderPcFile', (uri?: vscode.Uri) => renderPcFile(context, uri)),
    vscode.commands.registerCommand('beamngViewer.refresh', () => resetMount()),
    vscode.commands.registerCommand('beamngViewer.showSources', () => showSources()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('beamngViewer')) resetMount();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => resetMount()),
    { dispose: () => void mounted?.then((r) => r.vfs.dispose()) },
  );
}

export function deactivate(): void {
  void mounted?.then((r) => r.vfs.dispose());
}
