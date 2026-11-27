import * as vscode from 'vscode';
import {
  PROTOCOL_VERSION,
  type HostToWebview,
  type SrcRef,
  type VehicleLoadedMsg,
  type VehicleSummary,
  type WebviewToHost,
} from '../protocol/messages';

/** One webview panel showing one vehicle. Rendering lives entirely in src/webview. */
export class ViewerPanel {
  private readonly panel: vscode.WebviewPanel;
  private ready = false;
  private pending: HostToWebview[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly log: vscode.OutputChannel,
    title: string,
    private readonly handlers: {
      onReveal: (src: SrcRef) => void;
      onTextureRequest?: (vpath: string) => void;
    },
  ) {
    this.panel = vscode.window.createWebviewPanel('beamngViewer', title, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist')],
    });
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: WebviewToHost) => this.onMessage(m));
  }

  show(vehicle: VehicleSummary): void {
    this.panel.title = vehicle.config ? `${vehicle.model}: ${basename(vehicle.config)}` : `${vehicle.model} (defaults)`;
    this.post({ type: 'vehicle/show', version: PROTOCOL_VERSION, vehicle });
    this.panel.reveal();
  }

  loaded(data: VehicleLoadedMsg): void {
    this.post({ type: 'vehicle/loaded', version: PROTOCOL_VERSION, data });
  }

  error(message: string): void {
    this.post({ type: 'vehicle/error', version: PROTOCOL_VERSION, message });
  }

  /** Send any host message (meshes, materials, textures). Queued until the webview is ready. */
  post(msg: HostToWebview): void {
    if (this.ready) void this.panel.webview.postMessage(msg);
    else this.pending.push(msg);
  }

  private onMessage(m: WebviewToHost): void {
    switch (m.type) {
      case 'ready':
        if (m.version !== PROTOCOL_VERSION) this.log.appendLine(`[webview] protocol mismatch ${m.version}`);
        this.ready = true;
        for (const p of this.pending.splice(0)) void this.panel.webview.postMessage(p);
        break;
      case 'reveal':
        this.handlers.onReveal(m.src);
        break;
      case 'texture/request':
        this.handlers.onTextureRequest?.(m.vpath);
        break;
      case 'capabilities':
        this.log.appendLine(`[webview] compressed texture support: ${m.compressed.join(', ') || 'none'}`);
        break;
      case 'log':
        this.log.appendLine(`[webview:${m.level}] ${m.message}`);
        break;
    }
  }

  private html(): string {
    const webview = this.panel.webview;
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'));
    const nonce = makeNonce();
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} blob: data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --side: 300px; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); font: 12px var(--vscode-font-family); }
  #side { position: absolute; left: 0; top: 0; bottom: 0; width: var(--side); display: flex; flex-direction: column; border-right: 1px solid var(--vscode-panel-border); background: var(--vscode-sideBar-background); }
  #tabs { display: flex; border-bottom: 1px solid var(--vscode-panel-border); }
  #tabs button { flex: 1; background: none; border: none; color: inherit; padding: 6px; cursor: pointer; opacity: .7; font: inherit; }
  #tabs button.active { opacity: 1; border-bottom: 2px solid var(--vscode-focusBorder); }
  #tabbody { flex: 1; overflow: auto; padding: 4px 0; }
  #view { position: absolute; left: var(--side); right: 0; top: 0; bottom: 0; width: calc(100% - var(--side)); height: 100%; display: block; }
  #toolbar { position: absolute; left: calc(var(--side) + 8px); top: 8px; display: flex; gap: 6px; flex-wrap: wrap; }
  #toolbar label { background: var(--vscode-editorWidget-background); padding: 3px 6px; border-radius: 3px; cursor: pointer; user-select: none; }
  #hud { position: absolute; right: 8px; top: 8px; max-width: 50%; padding: 6px 8px; background: var(--vscode-editorWidget-background); border-radius: 4px; pointer-events: none; white-space: pre; }
  #hover { position: absolute; padding: 3px 6px; background: var(--vscode-editorHoverWidget-background); border: 1px solid var(--vscode-editorHoverWidget-border); border-radius: 3px; pointer-events: none; white-space: pre; display: none; }
  .row { display: flex; align-items: center; gap: 4px; padding: 1px 6px; white-space: nowrap; cursor: default; }
  .row:hover { background: var(--vscode-list-hoverBackground); }
  .row.sel { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
  .twisty { width: 12px; text-align: center; cursor: pointer; opacity: .8; }
  .slot { opacity: .65; }
  .part { cursor: pointer; }
  .part:hover { text-decoration: underline; }
  .empty { opacity: .45; font-style: italic; }
  .swatch { width: 8px; height: 8px; border-radius: 2px; flex: none; }
  .tag { font-size: 10px; opacity: .6; }
  .diag { padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border); cursor: pointer; white-space: normal; }
  .diag:hover { background: var(--vscode-list-hoverBackground); }
  .sev-error { color: var(--vscode-errorForeground); }
  .sev-warning { color: var(--vscode-editorWarning-foreground); }
  .muted { opacity: .6; padding: 8px; }
</style>
</head>
<body>
<div id="side">
  <div id="tabs"><button data-tab="parts" class="active">Parts</button><button data-tab="problems">Problems</button></div>
  <div id="tabbody"><div class="muted">Loading…</div></div>
</div>
<canvas id="view"></canvas>
<div id="toolbar">
  <label><input type="checkbox" id="showMeshes" checked> Flexbodies</label>
  <label><input type="checkbox" id="showProps" checked> Props</label>
  <label title="SPOTLIGHT / POINTLIGHT props (position markers)"><input type="checkbox" id="showLights" checked> Lights</label>
  <label><input type="checkbox" id="showNodes" checked> Nodes</label>
  <label><input type="checkbox" id="showBeams"> Beams</label>
  <label><input type="checkbox" id="colorByPart" checked> Colour by part</label>
  <label title="Flexbodies whose node groups are empty (the game does not draw them)"><input type="checkbox" id="showHidden"> Unbound</label>
</div>
<div id="hud">Loading…</div>
<div id="hover"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  onDidDispose(cb: () => void): void {
    this.panel.onDidDispose(cb);
  }
}

function basename(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
