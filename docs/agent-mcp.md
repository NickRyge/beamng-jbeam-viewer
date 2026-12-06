# Agent access to the skin editor (MCP)

An agent (Claude Code, or any MCP client) can read and edit the skin open in the viewer, live: every change
shows on the flat skin and the 3D car at once and is one undo step the user can take back. This is S6c of the
skin editor ([texture-editor-spec.md](texture-editor-spec.md) section 5). Built 2026-12-06.

## Using it

1. Open a vehicle in the viewer (any mode; the first agent call switches it to Skin mode).
2. Command palette: **BeamNG Viewer: Set Up Agent Access (MCP)**. It copies a line like
   `claude mcp add --transport http beamng-skin http://127.0.0.1:47815/mcp --header "Authorization: Bearer <token>"`.
3. Run that line in a terminal (add `--scope user` to have it in every project), start Claude Code, and ask it
   to work on the skin ("put a navy stripe along both sides", "organise and name my layers").

Settings: `beamngViewer.agent.enabled` (default on) and `beamngViewer.agent.port` (default 47815). The token is
made once and kept in the extension's global state, so the line keeps working. The server log is in the
**BeamNG Viewer** output channel (`Agent (MCP) server on ...`, one `MCP <tool> (n ms)` line per call).

## How it fits together

```
Claude Code ──HTTP POST /mcp (JSON-RPC)──▶ McpServer (src/agent/mcpServer.ts, extension host)
                                             │ tools/call
                                             ▼
                                    skinTools (src/agent/tools.ts) ──EditorBridge.request──▶ AgentHost (src/agent/host.ts)
                                                                                                │ post 'agent/request' {id, req}
                                                                                                ▼
                                                     webview: main.ts handleMessage ──▶ SkinAgent.handle (src/webview/agent.ts)
                                                                                                │ reads / edits the live SkinDoc
                                                     'agent/reply' {id, ok, result | error} ◀───┘
```

- **The webview owns the document** (as for every skin edit), so the agent's tools run there: reads come from the
  live `skinDoc`, edits go through `skinHost.edit` (undo step, redraw, linked mirrors and text boxes follow),
  renders use the same offscreen renderers as Render PNGs.
- **The host only transports**: `AgentHost.request` posts to the viewer that was active most recently
  (`ViewerPanel.lastActive`) and waits up to 60 s for the reply with the same id; PNG bytes in a reply become
  base64 there (`onReply`).
- **The edit logic is pure** (`src/skin/agentOps.ts`): `applyAgentOps(doc, ops)` works on a copy and checks the
  result with `parseSkinDoc`, so a bad call changes nothing and says which operation failed.

## Files

| File | What it does |
|---|---|
| `src/agent/mcpServer.ts` | `McpServer`: MCP over HTTP (POST JSON-RPC, JSON replies, no event stream or sessions). Methods: initialize (version negotiation, `MCP_VERSIONS`), ping, tools/list, tools/call (a thrown error becomes `isError: true`), resources/list, resources/read. Safety: listens on 127.0.0.1 only; refuses requests with an `Origin` header or a non-local `Host` (browsers, DNS rebinding); needs `Authorization: Bearer <token>` (constant-time check). `newToken()`. No vscode. |
| `src/agent/tools.ts` | The tool list (`skinTools(bridge)`), the guide resource (`skinResources`), `SERVER_INSTRUCTIONS` (sent at initialize), and the `EditorBridge` interface. Arguments are checked here; each tool is one `AgentRequest`. No vscode. |
| `src/agent/guide.ts` | `SKIN_GUIDE`: the text an agent reads first (what a skin is, the both-sides rule, UV units, every layer field, the tools, a working method, how to organise and name layers). **Keep it in step with `skin/project.ts` and `tools.ts`.** |
| `src/agent/host.ts` | `AgentHost` (vscode): starts / restarts the server from the settings, the token, the bridge to the webview (`request` / `onReply`), the setup command (`showSetup`). `BEAMNG_VIEWER_AGENT_PORT` overrides the port (tests use 0). |
| `src/skin/agentOps.ts` | `applyAgentOps` (the operations of `edit_skin`), `agentView` (layers with numbers rounded), `layerOutline` (id + group path per layer, top first). Pure. |
| `src/webview/agent.ts` | `SkinAgent.handle(req)`: every `AgentRequest` on the live editor; `partsList` (UV bounds, centre, share, partner per mesh), `layerParts` (samples each layer's outline over a 1024² map of which part is where; the smallest triangle wins like picking; clipped groups count only their parts), `render`. Gets what it needs from main.ts through `AgentContext`. |
| `src/protocol/messages.ts` | `AgentRequest` (the ops), `agent/request` (host → webview), `agent/reply` (webview → host). |
| `src/webview/main.ts` | Builds `skinAgent` (the `AgentContext`: ensureSkin enters Skin mode, edit = `skinHost.edit`, undo, mirror = `mirrorSkinSelection`, parts = `skinInfo.tris` minus hidden meshes, renderFlat / renderCar) and answers `agent/request` in `handleMessage`. |
| `src/extension.ts` | Creates the `AgentHost` at activation, the command `beamngViewer.agentSetup`, restarts on settings changes, routes `onAgentReply`; `testApi.agentServer()`. |

## Tools

| Tool | Request (`AgentRequest.op`) | Returns |
|---|---|---|
| `get_skin_guide` | (none: answered in the host) | the guide text |
| `get_editor_state` `{layers?}` | `state` | vehicle, project (name, file, unsaved, size), background, selection, outline; with `layers: true` the layer JSON |
| `get_layers` `{ids}` | `layers` | those layers as project JSON |
| `list_parts` | `parts` | per skin mesh: `uvBox`, `centre`, `share` of the sheet, `partner`; meshes the user hid |
| `layer_parts` `{ids?}` | `layerParts` | per layer: the parts it lies over with the share on each (`(no part ...)` = off the car) |
| `render_skin` `{views?, width?}` | `render` | PNG images: `flat`, `flat_mask`, `left`, `right`, `front`, `rear`, `top` |
| `edit_skin` `{ops}` | `apply` | ids made, refs, the new outline; or "Nothing changed: ops[i]...: why" |
| `mirror_layers` `{ids}` | `mirror` | the editor's mirror note and the mirrors' ids |
| `select_layers` `{ids}` | `select` | the selection |
| `undo` `{steps?}` | `undo` | how many steps were undone |

`edit_skin` operations (`AgentOp` in `agentOps.ts`): `add {layer, parent?, index?, ref?}`, `update {id, set}`
(material merged, `null` removes a field), `delete {id}`, `group {ids, name?, ref?}`, `ungroup {id}`,
`move {id, parent?, index?}` (index 0 = bottom), `rename {id, name}`, `background {material}`, `guides {set: [{at, angle}]}` (replaces the user's guide lines; get_editor_state lists them). `"$ref"` names a
layer made earlier in the same call. Pictures can't be added (no file to give); exporting isn't a tool on
purpose (the spec: nothing is exported without the user).

**Steering the agent.** In the first acceptance try (2026-12-06) the agent copied shapes to the other side with
`edit_skin` instead of using `mirror_layers`. The rule "draw one side, mirror it" is now in four places, since an
agent may read only some of them: `SERVER_INSTRUCTIONS` (sent at connect), the guide's section "Both sides of the
car: always mirror", and the `edit_skin` and `mirror_layers` descriptions. `test/mcpServer.test.ts` checks it is
there. Put a behaviour rule like this in the same places.

## Adding a tool

1. Add the request to `AgentRequest` in `src/protocol/messages.ts`.
2. Handle it in `SkinAgent.handle` (`src/webview/agent.ts`); if it needs something from main.ts, add it to
   `AgentContext` and to the `skinAgent` object in main.ts.
3. Add the tool (name, description, JSON schema, argument checks) to `skinTools` in `src/agent/tools.ts`.
4. Mention it in `SKIN_GUIDE` and in the table above.
5. Tests: the tool list and argument handling in `test/mcpServer.test.ts`; the webview side in the e2e case
   "Agent (MCP) requests" (`test/e2e/webview.fixture.test.ts`); pure logic in its own unit test.

## Tests

- `test/agentOps.test.ts`: the operations (refs, merge, group/move/ungroup, refusal of a whole bad call, outline).
- `test/mcpServer.test.ts`: the server over real HTTP (token, Origin/Host refusal, initialize, batch,
  notifications, tools/list, resources, tool errors, render images, 405/404/parse errors) with a fake editor.
- e2e "Agent (MCP) requests": `agent/request` messages to the real webview (enters Skin mode, parts, one undo
  step per edit with refs, layer parts, PNG renders, a refused call, select, undo).
- VS Code test (`test/vscode/suite.ts`): a real HTTP client against the running extension on the police ETK800:
  initialize, get_editor_state, list_parts, edit_skin, layer_parts, render_skin, undo.
