import * as http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { McpServer, MCP_VERSIONS } from '../src/agent/mcpServer';
import { SERVER_INSTRUCTIONS, skinResources, skinTools, type EditorBridge } from '../src/agent/tools';
import type { AgentRequest } from '../src/protocol/messages';

const TOKEN = 'test-token-123';
const asked: AgentRequest[] = [];
// a fake skin editor: answers like the webview would (render: base64 already, as the host makes it)
const bridge: EditorBridge = {
  request: async (req) => {
    asked.push(req);
    if (req.op === 'render') return { images: req.views.map((view) => ({ view, width: 4, height: 2, png: 'iVBORw0KGgo=' })) };
    if (req.op === 'apply') throw new Error('Nothing changed: ops[0].id: no layer "x"');
    return { op: req.op };
  },
};
const server = new McpServer({ name: 'beamng-skin', version: '1.2.3', instructions: 'hello', token: TOKEN, tools: skinTools(bridge), resources: skinResources() });
let port = 0;

/** POST a JSON body to the server (raw http, so Host and Origin can be set). */
function post(body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json?: any; text: string }> {
  return new Promise((resolve, reject) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request(
      { host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${TOKEN}`, ...headers } },
      (res) => {
        let text = '';
        res.on('data', (c: Buffer) => (text += c.toString()));
        res.on('end', () => {
          let json: unknown;
          try {
            json = text ? JSON.parse(text) : undefined;
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode ?? 0, json, text });
        });
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}
const call = (name: string, args: Record<string, unknown> = {}) => post({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } });

beforeAll(async () => {
  port = await server.listen(0);
});
afterAll(() => server.close());

describe('agent MCP server', () => {
  it('needs the token, and refuses browsers (an Origin) and names that only resolve here (Host)', async () => {
    const init = { jsonrpc: '2.0', id: 1, method: 'ping' };
    expect((await post(init, { Authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await post(init, { Authorization: '' })).status).toBe(401);
    expect((await post(init, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(init, { Host: `evil.example:${port}` })).status).toBe(403);
    expect((await post(init)).status).toBe(200);
  });

  it('initialize: the client\'s protocol version when known, else the newest; instructions and capabilities', async () => {
    const r = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    expect(r.json.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'beamng-skin', version: '1.2.3' }, instructions: 'hello', capabilities: { tools: {}, resources: {} } });
    const r2 = await post({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
    expect(r2.json.result.protocolVersion).toBe(MCP_VERSIONS[0]);
    // a notification is accepted with nothing to say
    expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    // a batch gets a batch
    const b = await post([{ jsonrpc: '2.0', id: 3, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }]);
    expect(b.json).toEqual([{ jsonrpc: '2.0', id: 3, result: {} }]);
  });

  it('lists the tools with object schemas, and the guide as a resource', async () => {
    const tools = (await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).json.result.tools as Array<{ name: string; inputSchema: { type: string } }>;
    expect(tools.map((t) => t.name)).toEqual(['get_skin_guide', 'get_editor_state', 'get_layers', 'list_parts', 'layer_parts', 'render_skin', 'edit_skin', 'mirror_layers', 'select_layers', 'undo']);
    expect(tools.every((t) => t.inputSchema.type === 'object')).toBe(true);
    const res = (await post({ jsonrpc: '2.0', id: 2, method: 'resources/list' })).json.result.resources;
    expect(res).toEqual([expect.objectContaining({ uri: 'beamng-skin://guide', mimeType: 'text/markdown' })]);
    const guide = (await post({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'beamng-skin://guide' } })).json.result.contents[0].text as string;
    expect(guide).toContain('# Making a BeamNG car skin');
    // agents copied shapes to the other side by hand: the guide, the instructions and the tools steer to mirror_layers
    expect(guide).toContain('## Both sides of the car: always mirror');
    expect(SERVER_INSTRUCTIONS).toContain('mirror_layers');
    expect(skinTools(bridge).find((t) => t.name === 'edit_skin')!.description).toContain('mirror_layers');
  });

  it('tools go to the editor; renders come back as images; an editor error is a tool error, not a protocol error', async () => {
    asked.length = 0;
    const g = await call('get_skin_guide');
    expect(g.json.result.content[0].text).toContain('## How to work');
    expect(asked).toEqual([]);
    await call('get_editor_state', { layers: true });
    await call('layer_parts');
    await call('undo', { steps: 99 });
    expect(asked).toEqual([{ op: 'state', layers: true }, { op: 'layerParts' }, { op: 'undo', steps: 30 }]);
    const r = await call('render_skin', { views: ['flat', 'left'], width: 99999 });
    expect(asked.at(-1)).toEqual({ op: 'render', views: ['flat', 'left'], width: 2048 });
    expect(r.json.result.content).toEqual([
      { type: 'text', text: 'flat (4×2)' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
      { type: 'text', text: 'left (4×2)' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ]);
    const bad = await call('render_skin', { views: ['sideways'] });
    expect(bad.json.result).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining('"sideways" is not one of') }] });
    const e = await call('edit_skin', { ops: [{ op: 'delete', id: 'x' }] });
    expect(e.json.result).toEqual({ content: [{ type: 'text', text: 'Nothing changed: ops[0].id: no layer "x"' }], isError: true });
    expect((await call('nope')).json.error.code).toBe(-32602);
  });

  it('GET (no event stream) and other paths are refused; bad JSON is a parse error', async () => {
    const get = await new Promise<number>((resolve) => {
      http.get({ host: '127.0.0.1', port, path: '/mcp', headers: { Authorization: `Bearer ${TOKEN}` } }, (res) => resolve(res.statusCode ?? 0)).end();
    });
    expect(get).toBe(405);
    const other = await new Promise<number>((resolve) => {
      http.get({ host: '127.0.0.1', port, path: '/', headers: { Authorization: `Bearer ${TOKEN}` } }, (res) => resolve(res.statusCode ?? 0)).end();
    });
    expect(other).toBe(404);
    const p = await post('{nope');
    expect([p.status, p.json.error.code]).toEqual([400, -32700]);
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'what/ever' })).json.error.code).toBe(-32601);
  });
});
