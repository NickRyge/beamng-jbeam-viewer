import * as vscode from 'vscode';
import {
  PROTOCOL_VERSION,
  type HostToWebview,
  type SrcRef,
  type VehicleLoadedMsg,
  type VehicleSummary,
  type WebviewToHost,
} from '../protocol/messages';
import { makeNonce, viewerHtml } from './html';

/** Skin editor file requests from the webview. */
export type SkinRequest = Extract<WebviewToHost, { type: 'skin/save' | 'skin/open' | 'skin/new' | 'skin/export' | 'skin/image' | 'skin/pasteImage' | 'skin/pasteImages' | 'skin/savePreset' | 'skin/deletePreset' | 'skin/savePairs' | 'skin/fonts' | 'skin/fontData' | 'skin/render' }>;

/** All open panels (read by the VS Code integration tests through the extension's exported API). */
export const openPanels = new Set<ViewerPanel>();

/** One webview panel showing one vehicle. Rendering lives entirely in src/webview. */
export class ViewerPanel {
  private readonly panel: vscode.WebviewPanel;
  ready = false;
  disposed = false;
  /** when the panel was last the active editor (the agent works on the most recent one) */
  lastActive = Date.now();
  private pending: HostToWebview[] = [];
  /** Errors the webview reported (uncaught exceptions etc.). */
  readonly webviewErrors: string[] = [];
  /** Edit-mode focus messages sent (part name or the note), for the VS Code tests. */
  readonly focusLog: string[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly log: { appendLine(line: string): void },
    title: string,
    private readonly handlers: {
      onReveal: (src: SrcRef, preserveFocus: boolean) => void;
      onTextureRequest?: (vpath: string) => void;
      onEditMode?: (on: boolean, partPath?: string) => void;
      onFocusPart?: (partPath: string) => void;
      onInspectBeam?: (index: number) => void;
      onInspectTriangle?: (index: number) => void;
      onMoveNodes?: (moves: Array<{ node: number; delta: [number, number, number] }>) => void;
      onEditPin?: (pinned: boolean) => void;
      onSkin?: (m: SkinRequest) => void;
      onAgentReply?: (m: Extract<WebviewToHost, { type: 'agent/reply' }>) => void;
    },
  ) {
    this.panel = vscode.window.createWebviewPanel('beamngViewer', title, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist')],
    });
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: WebviewToHost) => this.onMessage(m));
    openPanels.add(this);
    this.panel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) this.lastActive = Date.now();
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      openPanels.delete(this);
    });
  }

  /** Bring the viewer to the front with keyboard focus (tests: VS Code sends clipboard commands only to a focused webview). */
  focus(): void {
    this.panel.reveal(undefined, false);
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
    if (this.disposed) return;
    if (msg.type === 'edit/focus') {
      this.focusLog.push(msg.focus ? `${msg.focus.partName} cursor:${msg.focus.cursor.nodes.length}n${msg.focus.cursor.beams.length}b` : `none: ${msg.note}`);
      if (this.focusLog.length > 100) this.focusLog.shift();
    }
    if (this.ready) void this.panel.webview.postMessage(msg);
    else this.pending.push(msg);
  }

  dispose(): void {
    this.panel.dispose();
  }

  private onMessage(m: WebviewToHost): void {
    switch (m.type) {
      case 'ready':
        if (m.version !== PROTOCOL_VERSION) this.log.appendLine(`[webview] protocol mismatch ${m.version}`);
        this.ready = true;
        for (const p of this.pending.splice(0)) void this.panel.webview.postMessage(p);
        break;
      case 'reveal':
        this.handlers.onReveal(m.src, !!m.preserveFocus);
        break;
      case 'texture/request':
        this.handlers.onTextureRequest?.(m.vpath);
        break;
      case 'edit/mode':
        this.handlers.onEditMode?.(m.on, m.partPath);
        break;
      case 'edit/focusPart':
        this.handlers.onFocusPart?.(m.partPath);
        break;
      case 'inspect/beam':
        this.handlers.onInspectBeam?.(m.index);
        break;
      case 'inspect/triangle':
        this.handlers.onInspectTriangle?.(m.index);
        break;
      case 'edit/moveNodes':
        this.handlers.onMoveNodes?.(m.moves);
        break;
      case 'edit/pin':
        this.handlers.onEditPin?.(m.pinned);
        break;
      case 'skin/save':
      case 'skin/open':
      case 'skin/new':
      case 'skin/export':
      case 'skin/image':
      case 'skin/pasteImage':
      case 'skin/pasteImages':
      case 'skin/savePreset':
      case 'skin/deletePreset':
      case 'skin/savePairs':
      case 'skin/fonts':
      case 'skin/fontData':
      case 'skin/render':
        this.handlers.onSkin?.(m);
        break;
      case 'agent/reply':
        this.handlers.onAgentReply?.(m);
        break;
      case 'capabilities':
        this.log.appendLine(`[webview] compressed texture support: ${m.compressed.join(', ') || 'none'}`);
        break;
      case 'log':
        this.log.appendLine(`[webview:${m.level}] ${m.message}`);
        if (m.level === 'error') this.webviewErrors.push(m.message);
        break;
    }
  }

  private html(): string {
    const webview = this.panel.webview;
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'));
    const nonce = makeNonce();
    return viewerHtml({ cspSource: webview.cspSource, scriptUri: script.toString(), nonce });
  }

  onDidDispose(cb: () => void): void {
    this.panel.onDidDispose(cb);
  }
}

function basename(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}
