import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { addVehicleTypes, buildVehicleCatalog, DEFAULT_VEHICLE_TYPES, visibleVehicles, type VehicleEntry } from './catalog/VehicleCatalog';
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
import { runVehicleUpdate, runVehicleView, type SentAssets, type ViewSink } from './scene/runVehicleView';
import { OverlaySource } from './vfs/OverlaySource';
import { lockedNodes, planNodeMoves, type NodeMove } from './edit/nodeEdit';
import { namespaceOfPath } from './scene/reload';
import { affectsView, Debouncer, planReload, type ChangeType, type FileChange } from './scene/reload';
import type { DiagnosticMsg, MaterialMsg } from './protocol/messages';
import { openPanels, ViewerPanel, type SkinRequest } from './viewer/ViewerPanel';
import { AgentHost } from './agent/host';
import type { HostToWebview, SkinAction } from './protocol/messages';
import { ImageStore, readHistory, readProject, writeExport, writeHistory, writeProject, writeRenders } from './skin/files';
import { faceBytes, scanFonts, type InstalledFace } from './skin/fontScan';
import { parsePartPairs, type AllPartPairs, type PartPairs } from './skin/partPairs';
import { BUILTIN_PRESETS, IMAGE_EXTS, parsePresets, PROJECT_EXT, type DataMode, type SkinPreset } from './skin/project';
import type { LoadedVehicle } from './jbeam/loadVehicle';
import { beamDetails, computeFocus, cursorForPart, partSrc, triangleDetails, type Cursor } from './scene/focus';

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

/** Output channel wrapper (also records lines for tests). */
export type Log = { appendLine(line: string): void; show(preserveFocus?: boolean): void };
let log: Log;
let problems: IndexProblems;
let tree: VehiclesTree;
let skimCache: Promise<SkimCache>;
/** Mounted lazily on first use; reset when settings, workspace folders or the file set change. */
let mounted: Promise<Mounted> | undefined;
/** Where the skin editor's material presets live (VS Code's global state: every project, every vehicle). */
let presetStore: vscode.Memento | undefined;
const PRESETS_KEY = 'beamngViewer.skinPresets';

function loadPresets(): SkinPreset[] {
  return parsePresets(presetStore?.get<unknown>(PRESETS_KEY, []));
}

async function savePresets(presets: SkinPreset[]): Promise<void> {
  await presetStore?.update(PRESETS_KEY, presets);
  for (const s of sessions) s.panel.post({ type: 'skin/presets', presets });
}
/** The mirror's part pairs the user fixed (M4), per vehicle model; same store as the presets. */
const PAIRS_KEY = 'beamngViewer.skinPartPairs';
function loadPairs(): AllPartPairs {
  return parsePartPairs(presetStore?.get<unknown>(PAIRS_KEY, {}));
}
async function savePairs(model: string, pairs: PartPairs): Promise<void> {
  const all = loadPairs();
  const checked = parsePartPairs({ [model]: pairs })[model];
  if (checked) all[model] = checked;
  else delete all[model];
  await presetStore?.update(PAIRS_KEY, all);
  for (const s of sessions) s.panel.post({ type: 'skin/pairs', pairs: all });
}
/** Text of edited .jbeam documents, above every other source (live updates before saving). */
const overlay = new OverlaySource();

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
    ]).then(async ([r, cache, mcache, shapeCache]) => {
      r.vfs.add(overlay);
      log.appendLine(`Mounted ${r.vfs.getSources().length} sources in ${r.millis} ms (game: ${r.gamePath ?? 'not found'})`);
      log.appendLine(`Shape cache: ${shapeCache ? `${shapeCache.id} (${shapeCache.fileCount} files)` : 'not found'}`);
      for (const w of r.warnings) log.appendLine(`WARN ${w}`);
      if (r.warnings.length) void vscode.window.showWarningMessage(`BeamNG Viewer: ${r.warnings[0]}`);
      const m: Mounted = {
        ...r,
        catalog: await withTypes(r.vfs, buildVehicleCatalog(r.vfs)),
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

async function withTypes(vfs: MountResult['vfs'], catalog: VehicleEntry[]): Promise<VehicleEntry[]> {
  await addVehicleTypes(vfs, catalog);
  return catalog;
}

function vehicleTypes(): string[] {
  return vscode.workspace.getConfiguration('beamngViewer').get<string[]>('vehicleTypes') ?? DEFAULT_VEHICLE_TYPES;
}

function workspaceLabelsOf(m: Mounted): Set<string> {
  return new Set(m.vfs.getSources().filter((s) => s.kind === 'workspace').map((s) => s.label));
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

/** Index namespaces, log them, publish problems, persist the skim cache. `quiet`: live edits (no log, no cache write). */
async function indexNamespaces(m: Mounted, names: string[], quiet = false): Promise<NamespaceIndex[]> {
  const result = await Promise.all(names.map((n) => m.index.namespace(n)));
  if (quiet) {
    for (const ns of result) problems.update(ns);
    return result;
  }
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

/** One open viewer: what it shows and the assets serving its texture requests. */
interface ViewSession {
  panel: ViewerPanel;
  model: string;
  config?: string;
  assets?: SceneAssets;
  /** The last resolved vehicle (edit-mode focus is computed from it). */
  loaded?: LoadedVehicle;
  /** Meshes/materials the webview holds since the last full load (live updates may only use these). */
  sent?: SentAssets;
  /** Edit mode (docs/editor-spec.md): on, pinned, the last jbeam cursor seen, and a counter so only the newest focus is posted. */
  edit: { on: boolean; pinned: boolean; cursor?: Cursor; seq?: number };
  /** serialises loads/reloads of this viewer */
  queue: Promise<void>;
  /** Texture files the vehicle's materials use (lower-case VPaths without extension); skin exports never overwrite them. */
  textures?: Set<string>;
  /** Pictures of the skin project's image layers (written next to the project on save). */
  skinImages: ImageStore;
}
const sessions = new Set<ViewSession>();
/** The agent (MCP) server: src/agent, docs/agent-mcp.md. */
let agentHost: AgentHost | undefined;

/** (Re)load a session against a mount. `reload` keeps the webview's camera/visibility/selection/layer. */
function loadSession(s: ViewSession, m: Mounted, reload?: { changed: string[] }): Promise<void> {
  s.queue = s.queue.then(async () => {
    if (s.panel.disposed) return;
    const v = m.catalog.find((c) => c.model.toLowerCase() === s.model.toLowerCase());
    if (!v) {
      s.panel.error(`Vehicle "${s.model}" is no longer in any loaded source.`);
      return;
    }
    const assets = new SceneAssets(m.vfs, m.meshIndex, m.materialIndex);
    s.assets = assets;
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: `BeamNG: ${reload ? 'reloading' : 'loading'} ${v.model}…` },
        async () => {
          const index = await indexNamespaces(m, [v.model, 'common']);
          if (!reload) {
            s.panel.show({
              model: v.model,
              config: s.config,
              configCount: v.configs.length,
              jbeamCount: v.jbeamCount,
              sources: v.sources,
              index: index.map(summarize),
            });
          }
          await runVehicleView(
            m,
            v.model,
            s.config,
            sinkOf(s),
            assets,
            reload,
          );
          postFocus(s);
        },
      );
    } catch (e) {
      log.appendLine(`ERROR loading ${v.model}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      s.panel.error(e instanceof Error ? e.message : String(e));
    }
  });
  return s.queue;
}

function sinkOf(s: ViewSession): ViewSink {
  return {
    post: (msg) => {
      if (msg.type === 'materials') {
        s.textures ??= new Set();
        for (const def of Object.values(msg.materials)) {
          for (const p of [...Object.values(def?.maps ?? {}), ...Object.values(def?.layer2?.maps ?? {})]) if (p) s.textures.add(textureKey(p));
        }
      }
      s.panel.post(msg);
    },
    log: (line) => log.appendLine(line),
    loaded: (lv) => (s.loaded = lv),
    sent: (x) => (s.sent = x),
  };
}

/**
 * Live structure update after .jbeam text changes (typed or saved): nodes, beams and placements only.
 * Falls back to a full reload when new meshes/materials are needed; keeps the last good version while
 * a changed file has a syntax error.
 */
function updateSession(s: ViewSession, m: Mounted, changed: string[]): Promise<void> {
  s.queue = s.queue.then(async () => {
    if (s.panel.disposed) return;
    const names = changed.map((c) => c.slice(c.lastIndexOf('/') + 1));
    if (!s.assets || !s.sent) {
      void loadSession(s, m, { changed: names });
      return;
    }
    try {
      const r = await runVehicleUpdate(m, s.model, s.config, sinkOf(s), s.assets, s.sent, changed);
      if (r.kind === 'updated') {
        log.appendLine(`Updated ${s.model} from ${names.join(', ')} in ${r.millis} ms`);
        s.panel.post({ type: 'vehicle/note', text: '' });
        postFocus(s);
      } else if (r.kind === 'syntax') {
        const file = r.vpath.slice(r.vpath.lastIndexOf('/') + 1);
        s.panel.post({ type: 'vehicle/note', text: `⚠ ${file}:${r.line + 1}: ${r.message} (showing the last good version)` });
      } else {
        log.appendLine(`Live update of ${s.model} needs a full reload: ${r.reason}`);
        void loadSession(s, m, { changed: names });
      }
    } catch (e) {
      log.appendLine(`ERROR updating ${s.model}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    }
  });
  return s.queue;
}

/** Re-index the namespaces of changed .jbeam files and live-update the viewers that use them. */
async function applyJbeamEdits(vpaths: string[], quiet: boolean): Promise<void> {
  if (!mounted) return;
  const m = await mounted;
  const namespaces = [...new Set(vpaths.map(namespaceOfPath).filter((n): n is string => !!n))];
  for (const ns of namespaces) m.index.invalidate(ns);
  await indexNamespaces(m, namespaces, quiet);
  for (const s of sessions) {
    if (namespaces.includes(`/vehicles/${s.model.toLowerCase()}/`) || namespaces.includes('/vehicles/common/')) void updateSession(s, m, vpaths);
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
  const session: ViewSession = { model: v.model, config, queue: Promise.resolve(), edit: { on: false, pinned: false }, skinImages: new ImageStore() } as ViewSession;
  session.panel = new ViewerPanel(context.extensionUri, log, v.model, {
    onReveal: (src, preserveFocus) => {
      void getMount().then((mm) => revealSrc(mm.vfs, src, preserveFocus).catch((e) => log.appendLine(`ERROR reveal: ${String(e)}`)));
    },
    onTextureRequest: (vpath) => {
      const assets = session.assets;
      if (!assets) return;
      void assets.texture(vpath).then((texture) => {
        if (texture.kind === 'error') log.appendLine(`WARN texture ${vpath}: ${texture.message}`);
        session.panel.post({ type: 'texture/data', texture });
      });
    },
    onEditMode: (on, partPath) => setEditMode(session, on, partPath),
    onFocusPart: (partPath) => focusPart(session, partPath),
    onMoveNodes: (moves) => {
      moveNodes(session, moves).catch((e) => {
        log.appendLine(`ERROR moving nodes: ${String(e)}`);
        session.panel.post({ type: 'edit/result', ok: false, nodes: moves.map((x) => x.node), message: String(e) });
      });
    },
    onInspectTriangle: (index) => {
      const details = session.loaded && triangleDetails(session.loaded, index);
      if (details) session.panel.post({ type: 'inspect/triangle', index, details });
    },
    onInspectBeam: (index) => {
      const details = session.loaded && beamDetails(session.loaded, index);
      if (details) session.panel.post({ type: 'inspect/beam', index, details });
    },
    onEditPin: (pinned) => {
      session.edit.pinned = pinned;
      if (!pinned) {
        const c = vscode.window.activeTextEditor ? cursorOf(vscode.window.activeTextEditor) : undefined;
        if (c) session.edit.cursor = c;
      }
      postFocus(session);
    },
    onAgentReply: (m) => agentHost?.onReply(m),
    onSkin: (msg) => {
      handleSkin(session, msg).catch((e) => {
        const message = e instanceof Error ? e.message : String(e);
        log.appendLine(`WARN skin ${msg.type}: ${message}`);
        session.panel.post({ type: 'skin/result', action: skinActionOf(msg), ok: false, message });
      });
    },
  });
  sessions.add(session);
  session.panel.post({ type: 'skin/presets', presets: loadPresets() });
  session.panel.post({ type: 'skin/pairs', pairs: loadPairs() });
  session.panel.onDidDispose(() => sessions.delete(session));
  await loadSession(session, m);
}

/** The cursor of a .jbeam editor as a VPath position (undefined for other editors). */
function cursorOf(ed: vscode.TextEditor): Cursor | undefined {
  const doc = ed.document;
  let vpath: string | undefined;
  if (doc.uri.scheme === VFS_SCHEME) vpath = doc.uri.path;
  else if (doc.uri.scheme === 'file') vpath = toVPath(doc.uri.fsPath);
  if (!vpath || !vpath.toLowerCase().endsWith('.jbeam')) return undefined;
  const pos = ed.selection.active;
  return { vpath, offset: doc.offsetAt(pos), line: pos.line };
}

function setEditMode(s: ViewSession, on: boolean, partPath?: string): void {
  s.edit.on = on;
  if (!on) return;
  if (partPath && focusPart(s, partPath)) return;
  // the viewer has focus when its button is clicked, so look at the visible jbeam editors too
  const ed = [vscode.window.activeTextEditor, ...vscode.window.visibleTextEditors].find((e) => e && cursorOf(e));
  const c = ed ? cursorOf(ed) : undefined;
  if (c) s.edit.cursor = c;
  postFocus(s);
}

/** Focus a part chosen in the viewer, and show its definition without taking focus from the viewer. */
function focusPart(s: ViewSession, partPath: string): boolean {
  const c = s.loaded && cursorForPart(s.loaded, partPath);
  if (!c) return false;
  s.edit.cursor = c;
  postFocus(s);
  const src = partSrc(s.loaded!, partPath);
  if (src) void getMount().then((m) => revealSrc(m.vfs, src, true).catch((e) => log.appendLine(`ERROR reveal: ${String(e)}`)));
  return true;
}

/** Send the edit-mode focus for the session's last cursor, with the nodes the gizmo can't move. */
function postFocus(s: ViewSession): void {
  if (!s.edit.on || !s.loaded) return;
  const seq = (s.edit.seq = (s.edit.seq ?? 0) + 1);
  const loaded = s.loaded;
  const c = s.edit.cursor;
  const r = c ? computeFocus(loaded, c) : { focus: null, note: 'Put the text cursor in a .jbeam part of this vehicle.' };
  void (async () => {
    const f = r.focus;
    if (f && f.rows.nodes.length) {
      const list = [...loaded.assembled!.nodes.values()];
      const first = list[f.rows.nodes[0]!]!;
      const vpath = first.src?.vpath;
      const m = await getMount();
      const readOnly = !vpath ? 'the node has no source row' : m.vfs.resolve(vpath)?.source.absPath?.(vpath) ? undefined : 'the file is inside a game zip (read-only)';
      const text = vpath ? await m.vfs.read(vpath).then((b) => b.toString('utf8'), () => undefined) : undefined;
      f.locked = lockedNodes(text, f.partName, f.rows.nodes.map((i) => [i, list[i]!.id]), readOnly);
    }
    if (seq === s.edit.seq) s.panel.post({ type: 'edit/focus', focus: f, note: r.note, pinned: s.edit.pinned });
  })().catch((e) => log.appendLine(`ERROR focus: ${String(e)}`));
}

/**
 * Gizmo released: write the final positions into the part's jbeam text as one undoable edit, unsaved.
 * The text change then flows through the live update like typing does.
 */
async function moveNodes(s: ViewSession, moves: Array<{ node: number; delta: [number, number, number] }>): Promise<void> {
  const refuse = (message: string) => s.panel.post({ type: 'edit/result', ok: false, nodes: moves.map((x) => x.node), message });
  const a = s.loaded?.assembled;
  if (!a || !moves.length) return refuse('nothing loaded');
  const list = [...a.nodes.values()];
  const nodes = moves.map((x) => list[x.node]);
  if (nodes.some((n) => !n?.src)) return refuse('unknown node');
  // group by file and part (a mirrored move can reach the opposite part, e.g. door_L -> door_R);
  // everything is planned first and applied as ONE edit, so one Ctrl+Z undoes it and nothing is half-written
  const groups = new Map<string, { vpath: string; part: string; moves: NodeMove[] }>();
  moves.forEach((x, k) => {
    const n = nodes[k]!;
    const key = `${n.src!.vpath}|${n.partOrigin}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { vpath: n.src!.vpath, part: n.partOrigin, moves: [] }));
    g.moves.push({ id: n.id, ops: n.ops, delta: x.delta });
  });
  const m = await getMount();
  const edit = new vscode.WorkspaceEdit();
  const docs: vscode.TextDocument[] = [];
  let count = 0;
  for (const g of groups.values()) {
    const abs = m.vfs.resolve(g.vpath)?.source.absPath?.(g.vpath);
    if (!abs) return refuse(`${g.part}: the file is inside a game zip (read-only)`);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
    const plan = planNodeMoves(doc.getText(), g.part, g.moves);
    if ('error' in plan) return refuse(groups.size > 1 ? `${g.part}: ${plan.error}` : plan.error);
    for (const e of plan.edits) edit.replace(doc.uri, new vscode.Range(doc.positionAt(e.start), doc.positionAt(e.end)), e.text);
    count += plan.edits.length;
    if (!docs.includes(doc)) docs.push(doc);
  }
  if (count && !(await vscode.workspace.applyEdit(edit))) return refuse('VS Code refused the edit');
  // keep edited files visible, so unsaved changes never hide in a background buffer
  for (const doc of docs) {
    if (!vscode.window.visibleTextEditors.some((e) => e.document === doc)) {
      await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true });
    }
  }
  const parts = [...new Set([...groups.values()].map((g) => g.part))];
  log.appendLine(`Moved ${nodes.map((n) => n!.id).join(', ')} in ${parts.join(' + ')} (${count} values)`);
  s.panel.post({ type: 'edit/result', ok: true, nodes: moves.map((x) => x.node) });
}

/** A jbeam cursor moved: refocus every unpinned viewer in edit mode. */
function onCursor(ed: vscode.TextEditor | undefined): void {
  const c = ed ? cursorOf(ed) : undefined;
  if (!c) return; // the viewer itself or another file has focus: keep the last focus
  for (const s of sessions) {
    if (!s.edit.on || s.edit.pinned) continue;
    const prev = s.edit.cursor;
    if (prev && prev.vpath === c.vpath && prev.line === c.line && prev.offset === c.offset) continue;
    s.edit.cursor = c;
    postFocus(s);
  }
}

// ---------------------------------------------------------------- skin editor files (docs/texture-editor-spec.md section 4)

/** The skin editor's dialogs. The VS Code tests replace them (testApi.answerSkinDialogs). */
const skinDialogs = {
  save: (defaultUri: vscode.Uri) =>
    vscode.window.showSaveDialog({ defaultUri, filters: { 'Skin project': ['json'] }, saveLabel: 'Save skin project', title: 'Save skin project' }),
  open: (defaultUri: vscode.Uri) =>
    vscode.window
      .showOpenDialog({ defaultUri, canSelectMany: false, filters: { 'Skin project': ['json'] }, openLabel: 'Open skin project', title: 'Open skin project' })
      .then((r) => r?.[0]),
  discard: () => vscode.window.showWarningMessage('The skin has unsaved changes. Discard them?', { modal: true }, 'Discard').then((r) => r === 'Discard'),
  image: (defaultUri: vscode.Uri) =>
    vscode.window
      .showOpenDialog({ defaultUri, canSelectMany: false, filters: { Pictures: [...IMAGE_EXTS] }, openLabel: 'Place image', title: 'Place an image on the skin' })
      .then((r) => r?.[0]),
};

function skinActionOf(m: SkinRequest): SkinAction {
  if (m.type === 'skin/image' || m.type === 'skin/pasteImage') return 'image';
  if (m.type === 'skin/pasteImages') return 'pasteLayers';
  if (m.type === 'skin/savePreset' || m.type === 'skin/deletePreset') return 'preset';
  if (m.type === 'skin/savePairs') return 'pairs';
  if (m.type === 'skin/render') return 'render';
  return m.type === 'skin/save' ? (m.saveAs ? 'saveAs' : 'save') : m.type === 'skin/open' ? 'open' : m.type === 'skin/new' ? 'new' : 'export';
}

/** A texture reference as compared for the overwrite guard: lower case, no extension (.png/.dds resolve to each other). */
function textureKey(vpath: string): string {
  return vpath.toLowerCase().replace(/\.[a-z0-9]+$/, '');
}

/** The mod a vehicle's skins belong to: the first workspace folder / extra mod with `vehicles/<model>`, else the first folder. */
function modRootFor(model: string): string | undefined {
  const roots = [
    ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    ...(vscode.workspace.getConfiguration('beamngViewer').get<string[]>('extraMods') ?? []).filter((p) => !p.toLowerCase().endsWith('.zip')),
  ];
  return roots.find((r) => fs.existsSync(path.join(r, 'vehicles', model))) ?? roots[0];
}

/** Default folder for skin projects: `<mod>/skins`. */
function skinsDir(s: ViewSession): string {
  return path.join(modRootFor(s.model) ?? os.homedir(), 'skins');
}

/** postMessage may hand typed arrays over as plain objects depending on the VS Code version. */
function toBytes(x: unknown): Uint8Array {
  if (x instanceof Uint8Array) return x;
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  if (x && typeof x === 'object') return Uint8Array.from(Object.values(x as Record<string, number>));
  throw new Error('export data is not binary');
}

/** The installed fonts (looked up once, again on refresh); a face's id is its index here. */
let installedFonts: InstalledFace[] | undefined;

async function handleSkin(s: ViewSession, m: SkinRequest): Promise<void> {
  if (m.type === 'skin/fonts') {
    if (!installedFonts || m.refresh) {
      const t0 = Date.now();
      installedFonts = scanFonts();
      log.appendLine(`Fonts: ${installedFonts.length} faces in ${new Set(installedFonts.map((f) => f.family)).size} families (${Date.now() - t0} ms)`);
    }
    s.panel.post({ type: 'skin/fonts', faces: installedFonts.map(({ file: _file, index: _index, ...f }, id) => ({ ...f, id })) });
    return;
  }
  if (m.type === 'skin/fontData') {
    const f = installedFonts?.[m.id];
    if (!f) return s.panel.post({ type: 'skin/fontData', id: m.id, error: 'not in the font list' });
    try {
      s.panel.post({ type: 'skin/fontData', id: m.id, bytes: faceBytes(f) });
    } catch (e) {
      log.appendLine(`Font ${f.family} ${f.style} (${f.file}): ${e instanceof Error ? e.message : String(e)}`);
      s.panel.post({ type: 'skin/fontData', id: m.id, error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  const reply = (r: Omit<Extract<HostToWebview, { type: 'skin/result' }>, 'type'>) => s.panel.post({ type: 'skin/result', ...r });
  const action = skinActionOf(m);
  switch (m.type) {
    case 'skin/new':
    case 'skin/open': {
      if (m.dirty && !(await skinDialogs.discard())) return reply({ action, ok: false, cancelled: true });
      if (m.type === 'skin/new') {
        s.skinImages.clear();
        return reply({ action, ok: true, doc: null });
      }
      const uri = await skinDialogs.open(vscode.Uri.file(skinsDir(s)));
      if (!uri) return reply({ action, ok: false, cancelled: true });
      const r = await readProject(uri.fsPath);
      if ('error' in r) return reply({ action, ok: false, message: `${path.basename(uri.fsPath)}: ${r.error}` });
      const other = r.doc.vehicle.toLowerCase() !== s.model.toLowerCase();
      const { images, missing } = await s.skinImages.readFor(uri.fsPath, r.doc);
      const notes = [other ? `made for ${r.doc.vehicle}, shown on ${s.model}` : '', missing.length ? `pictures not found in images/: ${missing.join(', ')}` : ''].filter(Boolean);
      const history = await readHistory(uri.fsPath, r.doc);
      log.appendLine(`Opened skin project ${uri.fsPath}${notes.length ? ` (${notes.join('; ')})` : ''}; ${history.undo.length} undo step(s) saved with it`);
      return reply({ action, ok: true, path: uri.fsPath, doc: r.doc, images, missing, history, message: notes.join('; ') || undefined });
    }
    case 'skin/savePreset': {
      const name = m.preset.name.trim();
      if (!name || BUILTIN_PRESETS.some((b) => b.name === name)) return reply({ action, ok: false, message: `"${name}" is a built-in preset name; pick another` });
      const checked = parsePresets([m.preset])[0];
      if (!checked) return reply({ action, ok: false, message: 'that material can not be saved as a preset' });
      await savePresets([...loadPresets().filter((p) => p.name !== name), checked].sort((a, b) => a.name.localeCompare(b.name)));
      log.appendLine(`Skin preset saved: ${name}`);
      return reply({ action, ok: true, message: `Saved preset "${name}"` });
    }
    case 'skin/savePairs': {
      await savePairs(m.model, m.pairs);
      log.appendLine(`Skin part pairs for ${m.model}: ${Object.keys(m.pairs).length} fixed`);
      return;
    }
    case 'skin/deletePreset': {
      await savePresets(loadPresets().filter((p) => p.name !== m.name));
      log.appendLine(`Skin preset deleted: ${m.name}`);
      return reply({ action, ok: true, message: `Deleted preset "${m.name}"` });
    }
    case 'skin/pasteImages': {
      const renamed: Record<string, string> = {};
      const bad: string[] = [];
      for (const im of m.images) {
        const r = s.skinImages.add(im.file, toBytes(im.bytes));
        if ('error' in r) bad.push(r.error);
        else renamed[im.file] = r.file;
      }
      log.appendLine(`Skin layers pasted with ${Object.keys(renamed).length} picture(s)${bad.length ? `; refused: ${bad.join('; ')}` : ''}`);
      return reply({ action, ok: true, renamed, message: bad.length ? bad.join('; ') : undefined });
    }
    case 'skin/pasteImage': {
      const bytes = toBytes(m.bytes);
      const r = s.skinImages.add(m.name, bytes);
      if ('error' in r) return reply({ action, ok: false, message: r.error });
      log.appendLine(`Skin image pasted -> images/${r.file} (${bytes.length} bytes; copied into the project on save)`);
      return reply({ action, ok: true, purpose: m.purpose, image: { file: r.file, name: r.file.replace(/\.[^.]+$/, ''), bytes } });
    }
    case 'skin/image': {
      const uri = await skinDialogs.image(vscode.Uri.file(modRootFor(s.model) ?? os.homedir()));
      if (!uri) return reply({ action, ok: false, cancelled: true });
      const bytes = new Uint8Array(await fs.promises.readFile(uri.fsPath));
      const r = s.skinImages.add(path.basename(uri.fsPath), bytes);
      if ('error' in r) return reply({ action, ok: false, message: r.error });
      log.appendLine(`Skin image ${uri.fsPath} -> images/${r.file} (${bytes.length} bytes; copied into the project on save)`);
      return reply({ action, ok: true, purpose: m.purpose, image: { file: r.file, name: path.basename(uri.fsPath).replace(/\.[^.]+$/, ''), bytes } });
    }
    case 'skin/save': {
      let file = m.saveAs ? undefined : m.path;
      if (!file) {
        const uri = await skinDialogs.save(vscode.Uri.file(m.path ?? path.join(skinsDir(s), `${m.doc.name}${PROJECT_EXT}`)));
        if (!uri) return reply({ action, ok: false, cancelled: true });
        file = uri.fsPath;
      }
      try {
        const doc = await writeProject(file, m.doc);
        const { written, missing } = await s.skinImages.writeFor(file, doc);
        if (m.history) await writeHistory(file, m.history);
        log.appendLine(
          `${m.auto ? 'Autosaved' : 'Saved'} skin project ${file}${written.length ? ` + ${written.length} picture(s)` : ''}${missing.length ? ` (no picture for ${missing.join(', ')})` : ''}`,
        );
        return reply({ action, ok: true, auto: m.auto, path: file, doc, missing, message: missing.length ? `no picture for ${missing.join(', ')}` : undefined });
      } catch (e) {
        log.appendLine(`Saving skin project ${file} failed: ${e instanceof Error ? e.message : String(e)}`);
        return reply({ action, ok: false, auto: m.auto, path: file, message: e instanceof Error ? e.message : String(e) });
      }
    }
    case 'skin/render': {
      const files = await writeRenders(
        m.path,
        m.files.map((f) => ({ name: f.name, bytes: toBytes(f.bytes) })),
      );
      log.appendLine(`Rendered ${files.length} pictures: ${files.join(', ')}`);
      return reply({ action, ok: true, path: m.path, files });
    }
    case 'skin/export': {
      const t0 = Date.now();
      const files = await writeExport(
        m.path,
        m.doc,
        m.files.map((f) => ({ map: f.map, bytes: toBytes(f.bytes) })),
        (file) => {
          const vp = toVPath(file);
          return !!vp && !!s.textures?.has(textureKey(vp));
        },
      );
      log.appendLine(`Exported skin ${m.doc.width}×${m.doc.height} (data maps: ${m.data === 'red' ? 'red channel only' : 'grey'}) in ${Date.now() - t0} ms: ${files.join(', ')}`);
      return reply({ action, ok: true, path: m.path, files });
    }
  }
}

/** Map a file on disk to its VPath (workspace / extra mods / the game's compiled-shape cache). */
function toVPath(fsPath: string): string | undefined {
  const roots = [
    ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    ...(vscode.workspace.getConfiguration('beamngViewer').get<string[]>('extraMods') ?? []).filter((p) => !p.toLowerCase().endsWith('.zip')),
    path.join(userFolder(), 'temp'),
  ];
  for (const root of roots) {
    const rel = path.relative(root, fsPath);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const vpath = normalizeVPath(rel);
      if (/^\/vehicles\//i.test(vpath)) return vpath;
    }
  }
  return undefined;
}

/** Apply a batch of file changes: invalidate caches, refresh Problems, live-reload affected viewers. */
async function applyChanges(changes: FileChange[]): Promise<void> {
  const plan = planReload(changes);
  const relevant = plan.content.size + plan.configs.size > 0;
  if (!relevant) return;
  if (plan.structureOnly) {
    // only jbeam text changed: update nodes/beams in place instead of reloading meshes and textures
    log.appendLine(`Files changed: ${changes.map((c) => c.vpath.slice(c.vpath.lastIndexOf('/') + 1)).join(', ')} (live update)`);
    await applyJbeamEdits([...new Set(changes.map((c) => c.vpath))], false);
    return;
  }
  const names = [...new Set(changes.map((c) => c.vpath.slice(c.vpath.lastIndexOf('/') + 1)))];
  log.appendLine(`Files changed: ${names.join(', ')}${plan.remount ? ' (file set changed: remounting)' : ''}`);
  let m: Mounted;
  if (plan.remount) {
    resetMount();
    m = await getMount();
  } else {
    if (!mounted) return;
    m = await mounted;
    for (const ns of plan.parts) m.index.invalidate(ns);
    for (const ns of plan.materials) m.materialIndex.invalidate(ns);
    for (const ns of plan.meshes) m.meshIndex.invalidate(ns);
    if (plan.parts.size) await indexNamespaces(m, [...plan.parts]);
  }
  for (const s of sessions) {
    if (affectsView(plan, s)) void loadSession(s, m, { changed: names });
  }
}
async function pickVehicle(context: vscode.ExtensionContext): Promise<void> {
  const m = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: 'BeamNG: loading sources…' },
    () => getMount(),
  );
  const { visible } = visibleVehicles(m.catalog, vehicleTypes(), workspaceLabelsOf(m));
  const modelPick = await vscode.window.showQuickPick(
    visible.map((v) => ({ label: v.model, description: `${v.configs.length} configs`, detail: v.sources.join(', '), v })),
    { placeHolder: `Pick a vehicle (${visible.length} listed; types: ${vehicleTypes().join(', ')})`, matchOnDetail: true },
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

/** Exported from activate() for the VS Code integration tests (test/vscode). */
export interface TestApi {
  logLines: string[];
  panels(): Array<{ ready: boolean; disposed: boolean; webviewErrors: string[]; focusLog: string[] }>;
  /** What the viewer's Edit button does, for every open viewer. */
  setEditMode(on: boolean): void;
  /** What clicking a part in the viewer's overview does. */
  focusPart(partPath: string): void;
  /** What releasing the gizmo does: move node `id` by `delta` (BeamNG space). */
  moveNode(id: string, delta: [number, number, number]): Promise<void>;
  openViewer(model: string, config?: string): Promise<void>;
  closeViewers(): void;
  /** Give the first open viewer keyboard focus. */
  focusViewer(): void;
  /** Select every layer in the open viewers' skin editors (like Ctrl+A). */
  skinSelectAll(): void;
  /** Answer the skin editor's dialogs from now on (undefined = cancel); `discard`: answer to "discard unsaved changes?". */
  answerSkinDialogs(a: { save?: string; open?: string; discard?: boolean; image?: string }): void;
  /** What a skin bar button does, in every open viewer (enters Skin mode first). */
  skinCommand(action: SkinAction, opts?: { width?: number; data?: DataMode }): void;
  /** Performance probe in every open viewer: drag a shape for `ms` and log the frame timings. */
  skinProbe(ms: number): void;
  /** The agent (MCP) server's address and token (undefined while it isn't listening). */
  agentServer(): { url: string; token: string } | undefined;
}

export function activate(context: vscode.ExtensionContext): { testApi: TestApi } {
  presetStore = context.globalState;
  const channel = vscode.window.createOutputChannel('BeamNG Viewer');
  const logLines: string[] = [];
  // keep a copy of everything logged so tests can assert on it
  log = {
    appendLine: (line: string) => {
      logLines.push(line);
      if (logLines.length > 5000) logLines.shift();
      channel.appendLine(line);
    },
    show: (preserveFocus?: boolean) => channel.show(preserveFocus),
  };
  log.appendLine('BeamNG Viewer activated');
  // the agent (MCP) server: an agent such as Claude Code works in the open skin editor through it
  const agent = new AgentHost(context, log, () => [...sessions].map((s) => s.panel));
  agentHost = agent;
  void agent.start();
  context.subscriptions.push(
    agent,
    vscode.commands.registerCommand('beamngViewer.agentSetup', () => agent.showSetup()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('beamngViewer.agent')) void agent.start();
    }),
  );
  problems = new IndexProblems();
  const cacheFile = path.join(context.globalStorageUri.fsPath, 'skim-cache.json');
  skimCache = JsonFileSkimCache.load(cacheFile).catch(() => new MemorySkimCache());
  meshCache = JsonFileCache.load<string[]>(path.join(context.globalStorageUri.fsPath, 'mesh-cache.json'), MESH_CACHE_VERSION).catch(
    () => new MemoryCache<string[]>(),
  );
  tree = new VehiclesTree(async () => {
    const m = await getMount();
    const workspaceLabels = new Set(m.vfs.getSources().filter((s) => s.kind === 'workspace').map((s) => s.label));
    return { catalog: m.catalog, workspaceLabels, types: vehicleTypes() };
  });

  // live reload: jbeam/pc/materials/meshes/textures in the workspace, plus the game's compiled-shape cache
  const changes = new Debouncer<FileChange>(400, (batch) => {
    applyChanges(batch).catch((e) => log.appendLine(`ERROR applying file changes: ${String(e)}`));
  });
  const onFile = (type: ChangeType) => (uri: vscode.Uri) => {
    const vpath = toVPath(uri.fsPath);
    if (vpath) changes.push({ vpath, type });
  };
  // live updates from unsaved .jbeam text
  const jbeamEdits = new Debouncer<string>(150, (vpaths) => {
    applyJbeamEdits([...new Set(vpaths)], true).catch((e) => log.appendLine(`ERROR live update: ${String(e)}`));
  });
  const jbeamVPath = (doc: vscode.TextDocument) => {
    if (doc.uri.scheme !== 'file' || !doc.uri.fsPath.toLowerCase().endsWith('.jbeam')) return undefined;
    return toVPath(doc.uri.fsPath);
  };
  context.subscriptions.push(
    { dispose: () => jbeamEdits.dispose() },
    vscode.workspace.onDidChangeTextDocument((e) => {
      const vpath = jbeamVPath(e.document);
      if (vpath && e.contentChanges.length && overlay.set(vpath, e.document.getText(), e.document.uri.fsPath)) jbeamEdits.push(vpath);
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      // closed (maybe without saving): the file on disk shows through again
      const vpath = jbeamVPath(doc);
      if (vpath && overlay.delete(vpath)) jbeamEdits.push(vpath);
    }),
  );
  const cursorMoves = new Debouncer<vscode.TextEditor>(60, (eds) => onCursor(eds[eds.length - 1]));
  context.subscriptions.push(
    { dispose: () => cursorMoves.dispose() },
    vscode.window.onDidChangeTextEditorSelection((e) => cursorMoves.push(e.textEditor)),
    vscode.window.onDidChangeActiveTextEditor((ed) => ed && cursorMoves.push(ed)),
  );
  const watchers = [
    vscode.workspace.createFileSystemWatcher('**/*.{jbeam,pc,json,dae,cdae,dds,png,jpg,jpeg}'),
    vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(path.join(userFolder(), 'temp', 'vehicles')), '**/*.cdae')),
  ];
  for (const w of watchers) {
    context.subscriptions.push(w, w.onDidChange(onFile('change')), w.onDidCreate(onFile('create')), w.onDidDelete(onFile('delete')));
  }
  context.subscriptions.push(
    channel,
    problems,
    { dispose: () => changes.dispose() },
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

  return {
    testApi: {
      logLines,
      panels: () => [...openPanels].map((p) => ({ ready: p.ready, disposed: p.disposed, webviewErrors: [...p.webviewErrors], focusLog: [...p.focusLog] })),
      setEditMode: (on) => {
        for (const s of sessions) setEditMode(s, on);
      },
      focusPart: (partPath) => {
        for (const s of sessions) focusPart(s, partPath);
      },
      moveNode: async (id, delta) => {
        for (const s of sessions) {
          const list = [...(s.loaded?.assembled?.nodes.values() ?? [])];
          const i = list.findIndex((n) => n.id === id);
          if (i >= 0) await moveNodes(s, [{ node: i, delta }]);
        }
      },
      openViewer: (model, config) => openViewer(context, model, config),
      closeViewers: () => {
        for (const p of [...openPanels]) p.dispose();
      },
      focusViewer: () => [...openPanels][0]?.focus(),
      skinSelectAll: () => {
        for (const s of sessions) s.panel.post({ type: 'debug/skinSelectAll' });
      },
      answerSkinDialogs: (a) => {
        skinDialogs.save = async () => (a.save ? vscode.Uri.file(a.save) : undefined);
        skinDialogs.open = async () => (a.open ? vscode.Uri.file(a.open) : undefined);
        skinDialogs.discard = async () => !!a.discard;
        skinDialogs.image = async () => (a.image ? vscode.Uri.file(a.image) : undefined);
      },
      skinCommand: (action, opts) => {
        for (const s of sessions) s.panel.post({ type: 'skin/command', action, ...opts });
      },
      skinProbe: (ms) => {
        for (const s of sessions) s.panel.post({ type: 'debug/skinProbe', ms });
      },
      agentServer: () => (agent.url ? { url: agent.url, token: agent.token } : undefined),
    },
  };
}

export function deactivate(): void {
  void mounted?.then((r) => r.vfs.dispose());
}