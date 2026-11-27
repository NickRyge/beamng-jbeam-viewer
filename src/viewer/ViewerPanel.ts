import * as vscode from 'vscode';
import { PROTOCOL_VERSION, type HostToWebview, type VehicleSummary, type WebviewToHost } from '../protocol/messages';

/** One webview panel showing one vehicle. Rendering lives entirely in src/webview. */
export class ViewerPanel {
  private readonly panel: vscode.WebviewPanel;
  private ready = false;
  private pending: HostToWebview[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly log: vscode.OutputChannel,
    title: string,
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
    this.panel.title = vehicle.config ? `${vehicle.model}: ${basename(vehicle.config)}` : vehicle.model;
    this.post({ type: 'vehicle/show', version: PROTOCOL_VERSION, vehicle });
    this.panel.reveal();
  }

  private post(msg: HostToWebview): void {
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
  html, body { margin: 0; height: 100%; overflow: hidden; background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); font: 12px var(--vscode-font-family); }
  #view { position: absolute; inset: 0; }
  #hud { position: absolute; top: 8px; left: 8px; padding: 6px 8px; background: color-mix(in srgb, var(--vscode-editor-background) 80%, transparent); border-radius: 4px; pointer-events: none; white-space: pre; }
</style>
</head>
<body>
<canvas id="view"></canvas>
<div id="hud">Loading…</div>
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
