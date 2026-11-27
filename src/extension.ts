import * as vscode from 'vscode';
import { buildVehicleCatalog, type VehicleEntry } from './catalog/VehicleCatalog';
import { VehiclesTree } from './catalog/VehiclesTree';
import { mountSources, type MountResult } from './vfs/mountSources';
import { ViewerPanel } from './viewer/ViewerPanel';

let log: vscode.OutputChannel;
/** Mounted lazily on first use; reset when settings or workspace folders change. */
let mounted: Promise<MountResult & { catalog: VehicleEntry[] }> | undefined;
let tree: VehiclesTree;

function getMount(): Promise<MountResult & { catalog: VehicleEntry[] }> {
  if (!mounted) {
    const cfg = vscode.workspace.getConfiguration('beamngViewer');
    mounted = mountSources({
      gamePath: cfg.get<string>('gamePath') || undefined,
      extraMods: cfg.get<string[]>('extraMods') ?? [],
      workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    }).then((r) => {
      log.appendLine(`Mounted ${r.vfs.getSources().length} sources in ${r.millis} ms (game: ${r.gamePath ?? 'not found'})`);
      for (const w of r.warnings) log.appendLine(`WARN ${w}`);
      if (r.warnings.length) void vscode.window.showWarningMessage(`BeamNG Viewer: ${r.warnings[0]}`);
      return { ...r, catalog: buildVehicleCatalog(r.vfs) };
    });
  }
  return mounted;
}

function resetMount(): void {
  void mounted?.then((r) => r.vfs.dispose());
  mounted = undefined;
  tree?.refresh();
}

/** Open a viewer panel for `model`, using parts config `config` (VPath) or slot defaults. */
async function openViewer(context: vscode.ExtensionContext, model: string, config?: string): Promise<void> {
  const r = await getMount();
  const v = r.catalog.find((c) => c.model.toLowerCase() === model.toLowerCase());
  if (!v) {
    void vscode.window.showErrorMessage(`BeamNG Viewer: vehicle "${model}" not found in any loaded source.`);
    return;
  }
  log.appendLine(`Open ${v.model} ${config ?? '(slot defaults)'}`);
  const panel = new ViewerPanel(context.extensionUri, log, v.model);
  panel.show({ model: v.model, config, configCount: v.configs.length, jbeamCount: v.jbeamCount, sources: v.sources });
}

async function pickVehicle(context: vscode.ExtensionContext): Promise<void> {
  const r = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: 'BeamNG: indexing vehicles…' },
    () => getMount(),
  );
  const modelPick = await vscode.window.showQuickPick(
    r.catalog.map((v) => ({ label: v.model, description: `${v.configs.length} configs`, detail: v.sources.join(', '), v })),
    { placeHolder: `Pick a vehicle (${r.catalog.length} found)`, matchOnDetail: true },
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
  const r = await getMount();
  log.appendLine('--- Sources (highest priority first) ---');
  for (const s of r.vfs.getSources()) {
    log.appendLine(`[${s.kind} p=${s.priority}] ${s.label}  (${s.fileCount} files)  ${s.id}`);
  }
  log.show(true);
}

export function activate(context: vscode.ExtensionContext): void {
  log = vscode.window.createOutputChannel('BeamNG Viewer');
  log.appendLine('BeamNG Viewer activated');
  tree = new VehiclesTree(async () => {
    const r = await getMount();
    const workspaceLabels = new Set(r.vfs.getSources().filter((s) => s.kind === 'workspace').map((s) => s.label));
    return { catalog: r.catalog, workspaceLabels };
  });

  context.subscriptions.push(
    log,
    vscode.window.registerTreeDataProvider('beamngViewer.vehicles', tree),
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
