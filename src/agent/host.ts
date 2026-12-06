// The agent (MCP) server inside the extension host (docs/agent-mcp.md): starts the server from the settings, keeps
// its token, sends each tool request to the skin editor of the most recently active viewer and waits for the
// answer, and the "Set Up Agent Access" command that gives the user the line to connect Claude Code.
import * as vscode from 'vscode';
import type { AgentRequest, HostToWebview, WebviewToHost } from '../protocol/messages';
import { McpServer, newToken } from './mcpServer';
import { SERVER_INSTRUCTIONS, skinResources, skinTools, type EditorBridge } from './tools';

/** The viewer the agent works on: anything that can post to a webview, with when it was last active. */
export interface AgentTarget {
  post(msg: HostToWebview): void;
  lastActive: number;
  disposed: boolean;
}

const TOKEN_KEY = 'beamngViewer.agentToken';
const SERVER_NAME = 'beamng-skin';
/** a render of all seven views at full size takes a few seconds; anything this slow is stuck */
const REPLY_TIMEOUT_MS = 60_000;

export class AgentHost implements EditorBridge {
  private server: McpServer | undefined;
  private port: number | undefined;
  private seq = 0;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly log: { appendLine(line: string): void },
    /** the open viewers */
    private readonly targets: () => AgentTarget[],
  ) {}

  /** The token Claude Code sends; made once and kept (so the line the user added keeps working). */
  get token(): string {
    let t = this.context.globalState.get<string>(TOKEN_KEY);
    if (!t) {
      t = newToken();
      void this.context.globalState.update(TOKEN_KEY, t);
    }
    return t;
  }

  /** Where the server listens (undefined: off or not started). */
  get url(): string | undefined {
    return this.port ? `http://127.0.0.1:${this.port}/mcp` : undefined;
  }

  /** (Re)start from the settings beamngViewer.agent.enabled / .port. */
  async start(): Promise<void> {
    await this.stop();
    const cfg = vscode.workspace.getConfiguration('beamngViewer.agent');
    if (!cfg.get<boolean>('enabled', true)) {
      this.log.appendLine('Agent (MCP) server: off (beamngViewer.agent.enabled)');
      return;
    }
    // tests run beside the user's own VS Code: any free port (BEAMNG_VIEWER_AGENT_PORT=0)
    const env = process.env.BEAMNG_VIEWER_AGENT_PORT;
    const port = env !== undefined && env !== '' ? Number(env) : cfg.get<number>('port', 47815);
    const server = new McpServer({
      name: SERVER_NAME,
      version: String(this.context.extension?.packageJSON?.version ?? '0.0.0'),
      instructions: SERVER_INSTRUCTIONS,
      token: this.token,
      tools: skinTools(this),
      resources: skinResources(),
      log: (l) => this.log.appendLine(l),
    });
    try {
      this.port = await server.listen(port);
      this.server = server;
      this.log.appendLine(`Agent (MCP) server on ${this.url} (BeamNG Viewer: Set Up Agent Access gives the line for Claude Code)`);
    } catch (e) {
      this.log.appendLine(`WARN Agent (MCP) server could not listen on port ${port}: ${e instanceof Error ? e.message : String(e)} (change beamngViewer.agent.port)`);
    }
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = undefined;
    this.port = undefined;
    await s?.close();
  }

  /** The `claude mcp add` line for this server. */
  setupLine(): string | undefined {
    const url = this.url;
    return url ? `claude mcp add --transport http ${SERVER_NAME} ${url} --header "Authorization: Bearer ${this.token}"` : undefined;
  }

  /** Command: show and copy the line that connects Claude Code. */
  async showSetup(): Promise<void> {
    const line = this.setupLine();
    if (!line) {
      void vscode.window.showWarningMessage('The agent (MCP) server is not running: see the BeamNG Viewer output (setting beamngViewer.agent.enabled / .port).');
      return;
    }
    await vscode.env.clipboard.writeText(line);
    void vscode.window.showInformationMessage(
      `Copied: ${line.replace(/Bearer \S+"/, 'Bearer …"')}. Run it in a terminal (add "--scope user" for every project), then ask Claude to work on the skin; the viewer must be open.`,
    );
  }

  /** EditorBridge: one request to the skin editor of the most recently active viewer. */
  request(req: AgentRequest): Promise<unknown> {
    const t = this.targets()
      .filter((x) => !x.disposed)
      .sort((a, b) => b.lastActive - a.lastActive)[0];
    if (!t) return Promise.reject(new Error('No BeamNG viewer is open. Ask the user to open the vehicle in VS Code (BeamNG Viewer sidebar), then try again.'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`the skin editor did not answer in ${REPLY_TIMEOUT_MS / 1000} s`));
      }, REPLY_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      t.post({ type: 'agent/request', id, req });
    });
  }

  /** The webview's answer ('agent/reply'). PNG bytes become base64 here (MCP images are base64 text). */
  onReply(m: Extract<WebviewToHost, { type: 'agent/reply' }>): void {
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (!m.ok) return p.reject(new Error(m.error ?? 'the skin editor refused'));
    const r = m.result as { images?: Array<{ bytes?: unknown; png?: string }> } | undefined;
    if (r && Array.isArray(r.images)) {
      for (const im of r.images) {
        if (im.bytes !== undefined) {
          im.png = Buffer.from(toBytes(im.bytes)).toString('base64');
          delete im.bytes;
        }
      }
    }
    p.resolve(m.result);
  }

  dispose(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('VS Code is closing the viewer'));
    }
    this.pending.clear();
    void this.stop();
  }
}

/** postMessage may hand typed arrays over as plain objects depending on the VS Code version. */
function toBytes(x: unknown): Uint8Array {
  if (x instanceof Uint8Array) return x;
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  if (x && typeof x === 'object') return Uint8Array.from(Object.values(x as Record<string, number>));
  throw new Error('picture data is not binary');
}
