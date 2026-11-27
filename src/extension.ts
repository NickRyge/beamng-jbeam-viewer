import * as vscode from 'vscode';
import { buildVehicleCatalog, type VehicleEntry } from './catalog/VehicleCatalog';
import { mountSources, type MountResult } from './vfs/mountSources';
import { ViewerPanel } from './viewer/ViewerPanel';

let log: vscode.OutputChannel;
/** Mounted lazily on first use; reset when settings or workspace folders change. */
let mounted: Promise<MountResult> | undefined;

function getMount(): Promise<MountResult> {
  if (!mounted) {
    const cfg = vscode.workspace.getConfiguration('beamngViewer');
    mounted = mountSources({
      gamePath: cfg.get<string>('gamePath') || undefined,
      extraMods: cfg.get<string[]>('extraMods') ?? [],
      workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    }).then((r) => {
      log.appendLine(`Mounted ${r.vfs.getSources().length} sources in ${r.millis} ms (game: ${r.gamePath ?? 'not found'})`);
      for (const w of r.warnings) log.appendLine(`WARN ${w}`);
      if (r.warnings.length) void vscode.window.showWarningMessage(r.warnings[0]!);
      return r;
    });
  }
  return mounted;
}

function resetMount(): void {
  void mounted?.then((r) => r.vfs.dispose());
  mounted = undefined;
}

async function pickVehicle(context: vscode.ExtensionContext): Promise<void> {
  const r = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: 'BeamNG: indexing vehicles…' },
    () => getMount(),
  );
  const catalog = buildVehicleCatalog(r.vfs);
  const modelPick = await vscode.window.showQuickPick(
    catalog.map((v) => ({
      label: v.model,
      description: `${v.configs.length} configs`,
      detail: v.sources.join(', '),
      v,
    })),
    { placeHolder: `Pick a vehicle (${catalog.length} found)`, matchOnDetail: true },
  );
  if (!modelPick) return;

  const v: VehicleEntry = modelPick.v;
  let config: string | undefined;
  if (v.configs.length) {
    const cfgPick = await vscode.window.showQuickPick(
      [{ label: '(slot defaults)', vpath: undefined as string | undefined }].concat(
        v.configs.map((c) => ({ label: c.slice(c.lastIndexOf('/') + 1), vpath: c })),
      ),
      { placeHolder: `Parts config for ${v.model}` },
    );
    if (!cfgPick) return;
    config = cfgPick.vpath;
  }

  const panel = new ViewerPanel(context.extensionUri, log, v.model);
  panel.show({
    model: v.model,
    config,
    configCount: v.configs.length,
    jbeamCount: v.jbeamCount,
    sources: v.sources,
  });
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
  context.subscriptions.push(
    log,
    vscode.commands.registerCommand('beamngViewer.pickVehicle', () => pickVehicle(context)),
    vscode.commands.registerCommand('beamngViewer.showSources', () => showSources()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('beamngViewer')) resetMount();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => resetMount()),
    { dispose: resetMount },
  );
}

export function deactivate(): void {
  resetMount();
}
