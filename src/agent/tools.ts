// The skin editor's MCP tools (docs/agent-mcp.md). Each tool is a request to the open skin editor (the webview)
// through an EditorBridge; the webview does the work on the live document (src/webview/agent.ts), so the user sees
// every change at once and can undo it. No vscode imports: tests hand in a fake bridge.
import type { AgentRequest } from '../protocol/messages';
import { SKIN_GUIDE } from './guide';
import type { McpContent, McpResource, McpTool } from './mcpServer';

/** Sends one request to the skin editor the agent works on and resolves with its answer (rejects with its error). */
export interface EditorBridge {
  request(req: AgentRequest): Promise<unknown>;
}

const text = (v: unknown): McpContent[] => [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }];

/** What the server tells an agent when it connects. */
export const SERVER_INSTRUCTIONS =
  'Live access to the BeamNG skin editor open in VS Code (BeamNG JBeam Viewer, Skin mode). Read get_skin_guide first: it ' +
  'explains the skin sheet, the layer model and how to work. Then get_editor_state, list_parts and render_skin to see ' +
  'the skin; edit_skin changes it (one undo step per call; the user sees it live). When a design is the same on both ' +
  'sides of the car, draw one side only and use mirror_layers for the other: never copy shapes to the other side by hand. ' +
  'Nothing is exported by these tools.';

const VIEWS = ['flat', 'flat_mask', 'left', 'right', 'front', 'rear', 'top'] as const;

export function skinTools(bridge: EditorBridge): McpTool[] {
  return [
    {
      name: 'get_skin_guide',
      description: 'How to make a BeamNG car skin with this editor: the skin sheet (UV), parts, layers, materials, units, the tools and a working method. Read it before anything else.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => text(SKIN_GUIDE),
    },
    {
      name: 'get_editor_state',
      description:
        'The open skin project: vehicle, project file and size, background material, selection, an outline of every layer with its group path, and (layers: true) the layers as project JSON (UV coordinates rounded to 5 decimals).',
      inputSchema: {
        type: 'object',
        properties: { layers: { type: 'boolean', description: 'include the full layer JSON (default false: the outline only)' } },
        additionalProperties: false,
      },
      run: async (a) => text(await bridge.request({ op: 'state', layers: a.layers === true })),
    },
    {
      name: 'get_layers',
      description: 'Layers as project JSON (with their children), by id.',
      inputSchema: {
        type: 'object',
        properties: { ids: { type: 'array', items: { type: 'string' }, description: 'layer ids' } },
        required: ['ids'],
        additionalProperties: false,
      },
      run: async (a) => text(await bridge.request({ op: 'layers', ids: strings(a.ids, 'ids') })),
    },
    {
      name: 'list_parts',
      description:
        "The car's parts on the skin sheet (the named regions): each mesh that carries the skin, its UV bounds [u0, v0, u1, v1], centre, share of the sheet, its mirror partner on the other side, and whether the user hid it. Mesh names say what a part is (door_FL = front left door, ...).",
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => text(await bridge.request({ op: 'parts' })),
    },
    {
      name: 'layer_parts',
      description:
        'Which parts (meshes) each layer lies over, with the share of the layer on each: tells what a layer is for (a shape over door_FL and door_RL is a stripe along the left side). No ids: every layer that draws something.',
      inputSchema: {
        type: 'object',
        properties: { ids: { type: 'array', items: { type: 'string' }, description: 'layer ids (groups: what their layers cover); default all' } },
        additionalProperties: false,
      },
      run: async (a) => text(await bridge.request({ op: 'layerParts', ...(a.ids !== undefined ? { ids: strings(a.ids, 'ids') } : {}) })),
    },
    {
      name: 'render_skin',
      description:
        'Pictures of the skin as it is now: flat (the skin sheet), flat_mask (the sheet with where the game never shows it darkened and the UV layout lines; hidden meshes left out), and the car from left, right, front, rear, top. Look before and after editing.',
      inputSchema: {
        type: 'object',
        properties: {
          views: { type: 'array', items: { type: 'string', enum: [...VIEWS] }, description: 'default ["flat_mask", "left", "right"]' },
          width: { type: 'number', description: 'flat picture width in pixels, 256..2048 (default 1024); car views are 16:9 at most 1280 wide' },
        },
        additionalProperties: false,
      },
      run: async (a) => {
        const views = a.views === undefined ? ['flat_mask', 'left', 'right'] : strings(a.views, 'views');
        const bad = views.find((v) => !(VIEWS as readonly string[]).includes(v));
        if (bad) throw new Error(`views: "${bad}" is not one of ${VIEWS.join(', ')}`);
        const width = typeof a.width === 'number' ? Math.max(256, Math.min(2048, Math.round(a.width))) : 1024;
        const r = (await bridge.request({ op: 'render', views, width })) as { images: Array<{ view: string; png: string; width: number; height: number }> };
        return r.images.flatMap((im): McpContent[] => [
          { type: 'text', text: `${im.view} (${im.width}×${im.height})` },
          { type: 'image', data: im.png, mimeType: 'image/png' },
        ]);
      },
    },
    {
      name: 'edit_skin',
      description:
        'Change the skin: a list of operations applied together as ONE undo step, checked like a saved project (if any fails, nothing changes). Operations: ' +
        'add {layer, parent?, index?, ref?} (layer: a shape, text or group as project JSON; id, name, flags and missing material fields are filled in), ' +
        'update {id, set} (fields to set; a material is merged; null removes a field such as fade), delete {id}, ' +
        'group {ids, name?, ref?} (into a new group where the topmost of them was), ungroup {id}, ' +
        'move {id, parent?, index?} (parent: a group id or null for the top level; index 0 = bottom, none = top), ' +
        'rename {id, name}, background {material}, guides {set: [{at: [u, v], angle}]} (replaces the guide lines; angle in radians, 0 = horizontal, π/2 = vertical; they help the user line things up and are never exported). A layer made earlier in the call is named "$<ref>". ' +
        'See get_skin_guide for the layer fields. The new layers are selected, so the user sees them. ' +
        'Do not use add to build the other side of the car from a copy of this side: draw one side, then mirror_layers it.',
      inputSchema: {
        type: 'object',
        properties: {
          ops: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['add', 'update', 'delete', 'group', 'ungroup', 'move', 'rename', 'background', 'guides'] },
              },
              required: ['op'],
            },
          },
        },
        required: ['ops'],
        additionalProperties: false,
      },
      run: async (a) => text(await bridge.request({ op: 'apply', ops: a.ops })),
    },
    {
      name: 'mirror_layers',
      description:
        'THE way to make the other side of the car: copy layers to the other side through the 3D model (a door decal lands on the opposite door, reading forwards, even where the two sides sit differently on the sheet). The copies are linked: they follow their originals, so change only the originals afterwards and both sides stay equal. Use it for every design that is the same on both sides; mirror a whole side group at once. A layer that has a mirror already is skipped.',
      inputSchema: {
        type: 'object',
        properties: { ids: { type: 'array', items: { type: 'string' }, description: 'layer ids (groups go as a whole)' } },
        required: ['ids'],
        additionalProperties: false,
      },
      run: async (a) => text(await bridge.request({ op: 'mirror', ids: strings(a.ids, 'ids') })),
    },
    {
      name: 'select_layers',
      description: 'Select layers in the editor (to show the user what you mean). An empty list unselects.',
      inputSchema: {
        type: 'object',
        properties: { ids: { type: 'array', items: { type: 'string' } } },
        required: ['ids'],
        additionalProperties: false,
      },
      run: async (a) => text(await bridge.request({ op: 'select', ids: strings(a.ids, 'ids') })),
    },
    {
      name: 'undo',
      description: 'Undo the last change(s) in the editor (yours or the user\'s: check get_editor_state first). Each edit_skin call is one step.',
      inputSchema: { type: 'object', properties: { steps: { type: 'number', description: 'default 1, at most 30' } }, additionalProperties: false },
      run: async (a) => text(await bridge.request({ op: 'undo', steps: typeof a.steps === 'number' ? Math.max(1, Math.min(30, Math.round(a.steps))) : 1 })),
    },
  ];
}

export function skinResources(): McpResource[] {
  return [
    {
      uri: 'beamng-skin://guide',
      name: 'Skin making guide',
      description: 'How to make a BeamNG car skin with the skin editor (the same text as the get_skin_guide tool).',
      mimeType: 'text/markdown',
      read: () => SKIN_GUIDE,
    },
  ];
}

function strings(v: unknown, what: string): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`${what}: expected a list of strings`);
  return v as string[];
}
