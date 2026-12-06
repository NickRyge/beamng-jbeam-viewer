# Docs

Start here, whether you are a human or an agent.

| Doc | What it's for |
|---|---|
| [status.md](status.md) | **What works right now and what's next.** Read first. |
| [getting-started.md](getting-started.md) | Install, build, run, test. |
| [beamng-handbook.md](beamng-handbook.md) | **BeamNG knowledge for newcomers:** paths, file formats, loader/material/rendering facts, modding traps, how to discover more. |
| [code-map.md](code-map.md) | Where each piece of code lives and what it does. |
| [texture-editor-spec.md](texture-editor-spec.md) | Spec for the skin editor (flat canvas, shapes/images/groups, materials with patterns, export, AI functions). Draft. |
| [agent-mcp.md](agent-mcp.md) | **Agent access to the skin editor (MCP server):** setup, how a tool call travels from Claude Code to the webview and back, every file and tool, how to add a tool, tests. |
| [editor-spec.md](editor-spec.md) | Spec for the in-viewer jbeam editor (focus, decluttering, gizmo, write-back). Draft. |
| [ideas.md](ideas.md) | Nice-to-haves for later, roughly by value. |
| [DESIGN.md](DESIGN.md) | The full design: the BeamNG domain primer, architecture, milestones and open questions. |

## Keeping docs current (rule)

Any change that alters behaviour, structure or plans updates the docs **in the same commit**:
- Finished or started something: update `status.md`.
- Added, moved or renamed a module: update `code-map.md`.
- Changed setup, commands or settings: update `getting-started.md`.
- Learned a general BeamNG fact or trap: add it to `beamng-handbook.md`.
- Learned or verified a BeamNG fact, or changed the plan: update `DESIGN.md`, and flip `[assumed]` to `[verified]` where that applies.
