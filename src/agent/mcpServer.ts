// A small MCP server (Model Context Protocol, "streamable HTTP" transport, JSON replies only) for the skin
// editor's agent functions (docs/agent-mcp.md). Node's http, no SDK, no vscode: the tools are handed in, so
// tests drive it with plain HTTP requests.
//
// Safety: it listens on 127.0.0.1 only, every request needs `Authorization: Bearer <token>`, and requests with a
// browser Origin or a Host that isn't this machine are refused (a web page can't reach it, DNS rebinding included).
import * as crypto from 'node:crypto';
import * as http from 'node:http';

/** MCP protocol versions this server speaks (newest first); a client asking for another gets the newest. */
export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

/** What a tool returns: MCP content blocks. */
export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export interface McpTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments (an object schema) */
  inputSchema: Record<string, unknown>;
  /** Run it. Throw to report an error to the agent (it sees the message as a tool error, not a protocol error). */
  run(args: Record<string, unknown>): Promise<McpContent[]>;
}

export interface McpResource {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read(): string;
}

export interface McpServerOptions {
  name: string;
  version: string;
  /** shown to the agent at connection (what the server is for, where to start) */
  instructions: string;
  token: string;
  tools: McpTool[];
  resources?: McpResource[];
  log?: (line: string) => void;
}

type JsonRpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

/** Constant-time comparison of the bearer token. */
function tokenOk(header: string | undefined, token: string): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? '');
  if (!m) return false;
  const a = Buffer.from(m[1]!.trim());
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** A Host header naming this machine (127.0.0.1 / localhost / [::1], any port). */
function localHost(host: string | undefined): boolean {
  return !!host && /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host);
}

export class McpServer {
  private server: http.Server | undefined;
  constructor(private readonly o: McpServerOptions) {}

  /** Start listening on 127.0.0.1:`port` (0: any free port). Resolves with the port. */
  listen(port: number): Promise<number> {
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((e) => {
        this.o.log?.(`MCP: ${e instanceof Error ? e.message : String(e)}`);
        if (!res.headersSent) res.writeHead(500).end();
      });
    });
    this.server = server;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve((server.address() as { port: number }).port);
      });
    });
  }

  close(): Promise<void> {
    const s = this.server;
    this.server = undefined;
    return new Promise((r) => (s ? s.close(() => r()) : r()));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = (req.url ?? '').split('?')[0];
    if (url !== '/mcp') return void res.writeHead(404).end();
    // a browser page (any Origin) or a name that resolves here by DNS rebinding: refused
    if (req.headers.origin || !localHost(req.headers.host)) return void res.writeHead(403).end('forbidden');
    if (!tokenOk(req.headers.authorization, this.o.token)) return void res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end('unauthorized');
    // no server-to-client stream and no sessions to end
    if (req.method === 'GET' || req.method === 'DELETE') return void res.writeHead(405, { Allow: 'POST' }).end();
    if (req.method !== 'POST') return void res.writeHead(405, { Allow: 'POST' }).end();
    const body = await readBody(req, 4 * 1024 * 1024);
    let msg: unknown;
    try {
      msg = JSON.parse(body);
    } catch {
      return this.json(res, 400, rpcError(null, -32700, 'parse error'));
    }
    const batch = Array.isArray(msg);
    const items = (batch ? msg : [msg]) as JsonRpc[];
    const replies = (await Promise.all(items.map((m) => this.dispatch(m)))).filter((r): r is object => r !== undefined);
    // notifications and responses only: accepted, nothing to say
    if (!replies.length) return void res.writeHead(202).end();
    this.json(res, 200, batch ? replies : replies[0]);
  }

  private json(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  }

  /** One JSON-RPC message -> its reply (undefined for notifications). */
  private async dispatch(m: JsonRpc): Promise<object | undefined> {
    if (!m || typeof m !== 'object' || typeof m.method !== 'string') {
      // a response from the client (we never ask it anything) or garbage
      return m && typeof m === 'object' && 'id' in m && !('result' in m || 'error' in m) ? rpcError(m.id ?? null, -32600, 'invalid request') : undefined;
    }
    const id = m.id;
    if (id === undefined) return undefined; // notification (notifications/initialized, cancelled, ...)
    const p = m.params ?? {};
    switch (m.method) {
      case 'initialize': {
        const asked = typeof p.protocolVersion === 'string' ? p.protocolVersion : '';
        return rpcResult(id, {
          protocolVersion: MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS[0],
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false } },
          serverInfo: { name: this.o.name, version: this.o.version },
          instructions: this.o.instructions,
        });
      }
      case 'ping':
        return rpcResult(id, {});
      case 'tools/list':
        return rpcResult(id, { tools: this.o.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case 'tools/call': {
        const tool = this.o.tools.find((t) => t.name === p.name);
        if (!tool) return rpcError(id, -32602, `unknown tool ${String(p.name)}`);
        const args = p.arguments && typeof p.arguments === 'object' ? (p.arguments as Record<string, unknown>) : {};
        const t0 = Date.now();
        try {
          const content = await tool.run(args);
          this.o.log?.(`MCP ${tool.name} (${Date.now() - t0} ms)`);
          return rpcResult(id, { content, isError: false });
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          this.o.log?.(`MCP ${tool.name} failed: ${message}`);
          return rpcResult(id, { content: [{ type: 'text', text: message }], isError: true });
        }
      }
      case 'resources/list':
        return rpcResult(id, { resources: (this.o.resources ?? []).map(({ uri, name, description, mimeType }) => ({ uri, name, description, mimeType })) });
      case 'resources/read': {
        const r = (this.o.resources ?? []).find((x) => x.uri === p.uri);
        if (!r) return rpcError(id, -32002, `no resource ${String(p.uri)}`);
        return rpcResult(id, { contents: [{ uri: r.uri, mimeType: r.mimeType, text: r.read() }] });
      }
      case 'resources/templates/list':
        return rpcResult(id, { resourceTemplates: [] });
      case 'prompts/list':
        return rpcResult(id, { prompts: [] });
      default:
        return rpcError(id, -32601, `method not found: ${m.method}`);
    }
  }
}

const rpcResult = (id: string | number | null, result: unknown) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id: string | number | null, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

function readBody(req: http.IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => {
      n += c.length;
      if (n > max) {
        reject(new Error('request too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** A new random token (base64url, 32 bytes). */
export function newToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}
