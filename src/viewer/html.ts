/**
 * The viewer page. Pure function (no vscode import) so tests can load the exact same page in a browser.
 */
export interface ViewerHtmlOptions {
  cspSource: string;
  scriptUri: string;
  nonce: string;
}

export function viewerHtml(o: ViewerHtmlOptions): string {
  return `    <!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${o.cspSource} blob: data:; style-src 'unsafe-inline'; script-src 'nonce-${o.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --side: 300px; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); font: 12px var(--vscode-font-family); }
  #side { position: absolute; left: 0; top: 0; bottom: 0; width: var(--side); display: flex; flex-direction: column; border-right: 1px solid var(--vscode-panel-border); background: var(--vscode-sideBar-background); }
  #tabs { display: flex; border-bottom: 1px solid var(--vscode-panel-border); }
  #tabs button { flex: 1; background: none; border: none; color: inherit; padding: 6px; cursor: pointer; opacity: .7; font: inherit; }
  #tabs button.active { opacity: 1; border-bottom: 2px solid var(--vscode-focusBorder); }
  #tabbody { flex: 1; overflow: auto; padding: 4px 0; }
  .problem-filters { display: flex; flex-wrap: wrap; gap: 8px; padding: 2px 8px 6px; border-bottom: 1px solid var(--vscode-panel-border, #444); }
  .diag-file { padding: 6px 8px 2px; font-weight: 600; opacity: .85; word-break: break-all; }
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
  /* edit mode (docs/editor-spec.md): no side panel, a slim edit bar, node labels */
  body.editing { --side: 0px; }
  body.editing #side, body.editing #toolbar { display: none; }
  #editbar { position: absolute; left: 8px; top: 8px; display: none; gap: 6px; flex-wrap: wrap; align-items: center; }
  body.editing #editbar { display: flex; }
  #editbar > * { background: var(--vscode-editorWidget-background); padding: 3px 6px; border-radius: 3px; user-select: none; }
  #editbar button, #toolbar button.edit { color: inherit; border: 1px solid var(--vscode-panel-border, #555); cursor: pointer; font: inherit; }
  #editbar button.on { border-color: var(--vscode-focusBorder); background: var(--vscode-list-activeSelectionBackground); }
  #editbar input[type=range] { width: 80px; vertical-align: middle; }
  #labels { position: absolute; left: 0; top: 0; width: 0; height: 0; pointer-events: none; }
  .nlabel { position: absolute; left: 0; top: 0; font: 10px var(--vscode-editor-font-family, monospace); text-shadow: 0 0 2px #000, 0 0 2px #000; white-space: nowrap; display: none; }
</style>
</head>
<body>
<div id="side">
  <div id="tabs"><button data-tab="parts" class="active">Parts</button><button data-tab="problems">Problems</button></div>
  <div id="tabbody"><div class="muted">Loading…</div></div>
</div>
<canvas id="view"></canvas>
<div id="toolbar">
  <button id="editEnter" class="edit" type="button" title="Edit mode: the part under the text cursor is highlighted, the rest fades out">✎ Edit</button>
  <label title="Show one PBR layer of every material. Hatched = no map, the material's factor is shown.">Layer
    <select id="layer">
      <option value="full">Full (base colour)</option>
      <option value="baseColor">Base colour</option>
      <option value="normal">Normal</option>
      <option value="roughness">Roughness</option>
      <option value="metallic">Metallic</option>
      <option value="ao">Ambient occlusion</option>
      <option value="opacity">Opacity</option>
      <option value="emissive">Emissive</option>
      <option value="uv">UV checker</option>
    </select>
  </label>
  <label title="Vehicle paint (applies to materials that take the .pc paint: instanceDiffuse / colour palette)">Paint <input type="color" id="paintColor" value="#cccccc"> <button id="paintReset" type="button" title="Back to the .pc paint">Reset</button></label>
  <label><input type="checkbox" id="showMeshes" checked> Flexbodies</label>
  <label><input type="checkbox" id="showProps" checked> Props</label>
  <label title="SPOTLIGHT / POINTLIGHT props (position markers)"><input type="checkbox" id="showLights" checked> Lights</label>
  <label title="Spotlight direction and outer angle"><input type="checkbox" id="showCones"> Cones</label>
  <label><input type="checkbox" id="showNodes" checked> Nodes</label>
  <label><input type="checkbox" id="showBeams"> Beams</label>
  <label><input type="checkbox" id="colorByPart" checked> Colour by part</label>
  <label title="Flexbodies whose node groups are empty (the game does not draw them)"><input type="checkbox" id="showHidden"> Unbound</label>
</div>
<div id="editbar">
  <button id="editExit" type="button" class="on" title="Leave edit mode">✎ Edit</button>
  <button id="pin" type="button" title="Keep this part focused while the cursor moves elsewhere">📌 Pin</button>
  <button id="frame" type="button" title="Point the camera at the focused part (F)">Frame</button>
  <label title="Opacity of the focused part's meshes">Part <input type="range" id="focusOpacity" min="0" max="100" value="60"></label>
  <label title="Opacity of all other meshes">Rest <input type="range" id="ctxOpacity" min="0" max="100" value="15"></label>
  <label title="Show the nodes and beams of other parts, dimmed"><input type="checkbox" id="ctxWire"> Other wire</label>
  <label title="Node names"><input type="checkbox" id="showLabels" checked> Labels</label>
</div>
<div id="labels"></div>
<div id="hud">Loading…</div>
<div id="hover"></div>
<script nonce="${o.nonce}" src="${o.scriptUri}"></script>
</body>
</html>`;
}

export function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
