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
  html, body { margin: 0; height: 100%; overflow: hidden; background: var(--vscode-editor-background, #1e1e1e); color: var(--vscode-editor-foreground, #d4d4d4); font: 12px var(--vscode-font-family, sans-serif); }
  #side { position: absolute; left: 0; top: 0; bottom: 0; width: var(--side); display: flex; flex-direction: column; border-right: 1px solid var(--vscode-panel-border); background: var(--vscode-sideBar-background); }
  #tabs { display: flex; border-bottom: 1px solid var(--vscode-panel-border); }
  /* buttons look like VS Code's (secondary); the browser default (light grey) read as disabled */
  button { background: var(--vscode-button-secondaryBackground, #3a3d41); color: var(--vscode-button-secondaryForeground, #ccc); border: 1px solid var(--vscode-button-border, transparent); border-radius: 3px; padding: 2px 8px; font: inherit; cursor: pointer; }
  button:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
  button.primary { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); }
  button.primary:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
  #tabs button { flex: 1; background: none; border: none; color: inherit; padding: 6px; cursor: pointer; opacity: .7; font: inherit; }
  #tabs button.active { opacity: 1; border-bottom: 2px solid var(--vscode-focusBorder); }
  #tabbody { flex: 1; overflow: auto; padding: 4px 0; }
  .problem-filters { display: flex; flex-wrap: wrap; gap: 8px; padding: 2px 8px 6px; border-bottom: 1px solid var(--vscode-panel-border, #444); }
  .diag-file { padding: 6px 8px 2px; font-weight: 600; opacity: .85; word-break: break-all; }
  #view { position: absolute; left: var(--side); right: 0; top: 0; bottom: 0; width: calc(100% - var(--side)); height: 100%; display: block; }
  #toolbar { position: absolute; left: calc(var(--side) + 150px); top: 8px; display: flex; gap: 6px; flex-wrap: wrap; }
  #toolbar label { background: var(--vscode-editorWidget-background, #252526); padding: 3px 6px; border-radius: 3px; cursor: pointer; user-select: none; }
  #hud { position: absolute; right: 8px; top: 8px; max-width: 50%; padding: 6px 8px; background: var(--vscode-editorWidget-background, #252526); border-radius: 4px; pointer-events: none; white-space: pre; }
  /* Render | JBeam switch */
  #modeSwitch { position: absolute; left: calc(var(--side) + 8px); top: 6px; display: flex; padding: 2px; border-radius: 14px; background: var(--vscode-editorWidget-background, #252526); border: 1px solid var(--vscode-panel-border, #555); user-select: none; z-index: 2; }
  #modeSwitch span { padding: 3px 12px; border-radius: 12px; cursor: pointer; opacity: .7; transition: background .15s, color .15s, opacity .15s; }
  #modeSwitch span.on { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); opacity: 1; cursor: default; }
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
  #editbar { position: absolute; left: 150px; right: calc(50% + 16px); top: 8px; display: none; gap: 6px; flex-wrap: wrap; align-items: center; }
  body.editing #editbar { display: flex; }
  #editbar > * { background: var(--vscode-editorWidget-background, #252526); padding: 3px 6px; border-radius: 3px; user-select: none; }
  /* edit mode: part overview (shown when nothing is focused, or via Parts) */
  #overview { position: absolute; left: 8px; top: 44px; bottom: 8px; width: 280px; display: none; flex-direction: column; background: var(--vscode-sideBar-background, #252526); border: 1px solid var(--vscode-panel-border, #555); border-radius: 4px; z-index: 2; }
  body.editing.overview #overview { display: flex; }
  #overview .head { padding: 6px 8px; opacity: .8; }
  #partFilter { margin: 0 8px 6px; padding: 3px 6px; background: var(--vscode-input-background, #3c3c3c); color: inherit; border: 1px solid var(--vscode-input-border, #555); }
  #partList { flex: 1; overflow: auto; }
  .prow { display: flex; gap: 6px; padding: 2px 8px; cursor: pointer; white-space: nowrap; }
  .prow:hover { background: var(--vscode-list-hoverBackground, #2a2d2e); }
  .prow .tag { margin-left: auto; }
  /* edit mode: click cards (node defined elsewhere, beam details) */
  #card { position: absolute; display: none; max-width: 380px; max-height: 60%; overflow: auto; padding: 8px 10px; background: var(--vscode-editorHoverWidget-background, #252526); border: 1px solid var(--vscode-editorHoverWidget-border, #454545); border-radius: 4px; z-index: 3; box-shadow: 0 2px 8px rgba(0,0,0,.4); }
  #card .title { font-weight: 600; margin-bottom: 4px; padding-right: 16px; }
  #card .x { position: absolute; right: 8px; top: 6px; cursor: pointer; opacity: .7; }
  #card .sub { opacity: .75; margin: 2px 0; word-break: break-all; }
  #card ul { margin: 4px 0; padding-left: 16px; }
  #card table { border-collapse: collapse; font: 11px var(--vscode-editor-font-family, monospace); margin-top: 4px; }
  #card td { padding: 0 10px 0 0; }
  #card td.k.beam { color: var(--vscode-symbolIcon-propertyForeground, #9cdcfe); }
  #card button { margin: 6px 6px 0 0; }
  #editbar .seg { padding: 0; display: inline-flex; }
  #editbar .seg button { border-radius: 0; background: transparent; padding: 3px 8px; }
  #editbar .seg button.on { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); }
  /*
   * skin editor (docs/texture-editor-spec.md, usability pass): a bar across the top, then side by side
   * the car | the tool rail | the flat skin | the layers dock. --skin-car and --skin-dock are set by the
   * dividers (skinLayout.ts); the car and the skin start equal.
   */
  body.skinning { --side: 0px; --skin-top: 34px; --skin-rail: 40px; --skin-car: calc((100% - var(--skin-rail) - var(--skin-dock)) / 2); --skin-dock: 300px; }
  body.skinning #side, body.skinning #toolbar { display: none; }
  body.skinning #view, #carOverlay { left: 0; top: var(--skin-top); width: var(--skin-car); height: calc(100% - var(--skin-top)); }
  #flat, #flatOverlay { position: absolute; left: calc(var(--skin-car) + var(--skin-rail)); top: var(--skin-top); width: calc(100% - var(--skin-car) - var(--skin-rail) - var(--skin-dock)); height: calc(100% - var(--skin-top)); display: none; box-sizing: border-box; }
  #flatOverlay, #carOverlay { pointer-events: none; }
  /* typing a text on the flat skin: only the caret and the selection show (the skin draws the letters) */
  .skinTextBox { position: fixed; z-index: 30; margin: 0; padding: 0; border: 1px dashed #3ea6ff; outline: none; background: rgba(62, 166, 255, 0.06); color: transparent; caret-color: #3ea6ff; resize: none; overflow: hidden; white-space: pre; field-sizing: content; transform-origin: 50% 50%; }
  .skinTextBox::selection { background: rgba(62, 166, 255, 0.35); }
  body.skinning #flat, body.skinning #flatOverlay { display: block; }
  body.pickmesh #flat, body.pickmesh #view { cursor: crosshair; }
  #pairsBox { position: absolute; right: calc(var(--skin-dock) + 8px); top: calc(var(--skin-top) + 8px); max-height: calc(100% - var(--skin-top) - 24px); max-width: 60%; overflow: auto; display: none; z-index: 5; padding: 6px 8px; background: var(--vscode-editorWidget-background, #252526); border: 1px solid var(--vscode-panel-border, #555); border-radius: 4px; }
  body.skinning #pairsBox.on { display: block; }
  #pairsBox .head { display: flex; gap: 8px; align-items: center; margin-bottom: 4px; }
  #pairsBox .head b { flex: 1; }
  #pairsBox table { border-collapse: collapse; }
  #pairsBox td, #pairsBox th { padding: 1px 6px; text-align: left; white-space: nowrap; }
  #pairsBox tr:hover td { background: var(--vscode-list-hoverBackground, #2a2d2e); }
  #pairsBox .src { opacity: .7; }
  #pairsBox .bad { color: var(--vscode-editorWarning-foreground, #cca700); }
  #skinPairs.on { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); }
  #carOverlay { position: absolute; display: none; }
  body.skinning.oncar #carOverlay { display: block; }
  #skinTools, #skinPanel { position: absolute; display: none; background: var(--vscode-sideBar-background, #252526); padding: 4px; user-select: none; box-sizing: border-box; }
  body.skinning #skinTools, body.skinning #skinPanel { display: flex; flex-direction: column; gap: 3px; }
  /* the tool rail sits against the skin's left edge: these are the skin's tools */
  #skinTools { left: var(--skin-car); top: var(--skin-top); bottom: 0; width: var(--skin-rail); align-items: center; border-left: 1px solid var(--vscode-panel-border, #444); border-right: 1px solid var(--vscode-panel-border, #444); }
  #skinTools button { width: 30px; padding: 4px 0; text-align: center; }
  #skinTools hr { width: 22px; border: 0; border-top: 1px solid var(--vscode-panel-border, #555); margin: 2px 0; }
  #skinDrawOnPart.on, #skinHideMesh.on, #skinTools button.on { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); }
  #skinPanel { right: 0; top: var(--skin-top); bottom: 0; width: var(--skin-dock); overflow-y: auto; border-left: 1px solid var(--vscode-panel-border, #444); }
  /* dividers: drag to resize, double-click for the default sizes */
  .skinSplit { position: absolute; top: var(--skin-top); bottom: 0; width: 7px; margin-left: -3px; cursor: col-resize; display: none; z-index: 3; }
  .skinSplit:hover, .skinSplit.drag { background: var(--vscode-focusBorder, #007fd4); background-clip: content-box; padding: 0 2px; box-sizing: border-box; }
  body.skinning .skinSplit { display: block; }
  #splitCar { left: var(--skin-car); }
  #splitDock { left: calc(100% - var(--skin-dock)); }
  #skinPanel { overflow: hidden; padding: 0; gap: 0; }
  #skinPanel .head { display: flex; gap: 3px; align-items: center; padding: 4px; border-bottom: 1px solid var(--vscode-panel-border, #444); }
  #skinPanel .head b { flex: 1; }
  #layerList { flex: 1; overflow-y: auto; min-height: 40px; padding: 2px 0; }
  .lrow, .lrow-bg { display: flex; gap: 4px; align-items: center; padding: 2px 4px; cursor: pointer; white-space: nowrap; border-left: 3px solid transparent; }
  .lrow:hover, .lrow-bg:hover { background: var(--vscode-list-hoverBackground, #2a2d2e); }
  .lrow.sel, .lrow-bg.sel { background: var(--vscode-list-activeSelectionBackground, #04395e); color: var(--vscode-list-activeSelectionForeground, #fff); border-left-color: var(--vscode-focusBorder, #3ea6ff); }
  .lrow.hidden .lname { opacity: .45; }
  .lrow .ltog { width: 16px; text-align: center; opacity: .8; }
  .lrow .lname, .lrow-bg .lname { flex: 1; overflow: hidden; text-overflow: ellipsis; }
  .lrow-bg .lname { font-style: italic; }
  .lrow .ltwist { width: 12px; text-align: center; opacity: .8; }
  #styleClose { padding: 0 6px; }
  .lrow .lop { opacity: .6; font-size: 90%; }
  .lsw { width: 16px; height: 12px; border-radius: 2px; flex: none; border: 1px solid rgba(128,128,128,.6); font-size: 10px; line-height: 12px; text-align: center; box-sizing: border-box; }
  .lsw.icon { border: 0; }
  .lsw.pat { background-image: repeating-linear-gradient(45deg, transparent 0 2px, rgba(255,255,255,.55) 2px 3px); }
  .lfx { font-size: 10px; font-style: italic; font-weight: 600; color: var(--vscode-textLink-foreground, #3ea6ff); }
  /* Photoshop-style effect lines under a layer: click one to open the layer at that setting */
  .fxl { padding: 1px 4px 1px 0; font-size: 11px; opacity: .75; cursor: pointer; white-space: nowrap; }
  .fxl:hover { opacity: 1; background: var(--vscode-list-hoverBackground, #2a2d2e); }
  .lrow.drop-above { box-shadow: inset 0 2px 0 var(--vscode-focusBorder, #007fd4); }
  .lrow.drop-below { box-shadow: inset 0 -2px 0 var(--vscode-focusBorder, #007fd4); }
  .lrow.drop-into { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: -1px; }
  #layerList.dragging .lrow { cursor: grabbing; }
  .lrow input.lname { font: inherit; color: inherit; background: var(--vscode-input-background, #3c3c3c); border: 1px solid var(--vscode-focusBorder, #007fd4); padding: 0 2px; }
  /* the style pane under the list (Figma-like): the selection's style; its header folds it; the line above resizes it */
  #paneSplit { flex: none; height: 5px; cursor: row-resize; border-top: 1px solid var(--vscode-panel-border, #444); }
  #paneSplit:hover { background: var(--vscode-focusBorder, #3ea6ff); }
  #styleCard { display: flex; flex-direction: column; flex: none; height: var(--pane-h, 340px); overflow-y: auto; background: var(--vscode-sideBar-background, #252526); }
  #styleCard .ch { display: flex; gap: 6px; align-items: center; padding: 5px 6px; border-bottom: 1px solid var(--vscode-panel-border, #444); position: sticky; top: 0; z-index: 1; min-height: 22px; cursor: pointer; background: var(--vscode-sideBarSectionHeader-background, #2d2d30); }
  #styleCard .ch:hover { background: var(--vscode-list-hoverBackground, #37373d); }
  #styleCard.closed { height: auto; overflow: hidden; }
  #styleCard.closed > :not(.ch), #styleCard.none .ssec { display: none !important; }
  #styleCard.closed .ch { border-bottom: 0; }
  #styleCard.none #styleNote { display: block; padding: 10px 8px; }
  #styleActs { display: flex; gap: 2px; flex: none; }
  #styleActs button { padding: 1px 5px; font-size: 11px; }
  #styleCard.bg #styleActs, #styleCard.none #styleActs { display: none; }
  #styleCard .ch .grow { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #styleNote { padding: 2px 6px 4px; opacity: .7; font-size: 11px; white-space: normal; }
  #styleNote:empty { display: none; }
  .ssec { border-bottom: 1px solid var(--vscode-panel-border, #444); }
  .ssec .sh { display: flex; gap: 6px; align-items: center; padding: 4px 6px; cursor: pointer; font-weight: 600; }
  .ssec .sh .tw { width: 10px; font-size: 10px; opacity: .7; }
  .ssec .sh .st { flex: 1; }
  .ssec .sb { padding: 0 6px 6px; display: flex; flex-direction: column; gap: 3px; }
  .ssec.off .sb, .ssec.folded .sb { display: none; }
  #styleCard.bg .ssec:not(#skinBgProps), #styleCard:not(.bg) #skinBgProps { display: none; }
  #styleCard label { display: flex; justify-content: space-between; gap: 6px; align-items: center; }
  #styleCard input[type=range] { width: 110px; }
  #styleCard input[type=number] { width: 64px; }
  /* on/off switches in the section headers */
  input.sw { appearance: none; -webkit-appearance: none; width: 26px; height: 14px; margin: 0; border-radius: 7px; background: #555; position: relative; cursor: pointer; flex: none; }
  input.sw::after { content: ""; position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%; background: #ddd; transition: left .12s; }
  input.sw:checked { background: var(--vscode-button-background, #0e639c); }
  input.sw:checked::after { left: 14px; background: #fff; }
  #skinProps .row { display: flex; gap: 3px; }
  #presetName { flex: 1; min-width: 0; }
  #skinFade input.bad { outline: 1px solid var(--vscode-inputValidation-errorBorder, #be1100); }
  #fadeStops { width: 150px; }
  #patternProps { display: none; }
  #patternProps.on { display: flex; flex-direction: column; gap: 3px; }
  #skinImage { display: none; }
  #secMirror { display: none; }
  #secMirror.on { display: block; }
  #secClip { display: none; }
  #secClip.on { display: block; }
  #secText { display: none; }
  #secText.on { display: block; }
  #textFont { display: flex; justify-content: space-between; align-items: center; width: 100%; font-size: 15px; text-align: left; padding: 3px 6px; overflow: hidden; white-space: nowrap; }
  #textFontNote { font-size: 11px; color: var(--vscode-editorWarning-foreground, #e9a700); }
  #textFontNote:empty { display: none; }
  #textAlign button.on { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); }
  #textOutlineW { width: 56px; }
  .fontPicker { position: fixed; z-index: 40; width: 310px; display: flex; flex-direction: column; background: var(--vscode-editorWidget-background, #252526); border: 1px solid var(--vscode-editorWidget-border, #454545); border-radius: 4px; box-shadow: 0 6px 20px rgba(0, 0, 0, .5); }
  .fontPicker input[type=search] { margin: 6px; }
  .fontPicker .fpList { flex: 1; overflow: auto; padding: 0 4px; }
  .fontPicker .fpHead { font-size: 11px; opacity: .7; padding: 4px 6px 2px; }
  .fontPicker .fpRow { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; padding: 3px 6px; border-radius: 3px; cursor: pointer; }
  .fontPicker .fpRow span { font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .fontPicker .fpRow small { opacity: .6; font-size: 10px; flex: none; }
  .fontPicker .fpRow.on, .fontPicker .fpRow:hover { background: var(--vscode-list-hoverBackground, #2a2d2e); }
  .fontPicker .fpRow.cur { outline: 1px solid var(--vscode-focusBorder, #3ea6ff); }
  .fontPicker .fpFoot { display: flex; justify-content: space-between; align-items: center; gap: 6px; padding: 5px 6px; font-size: 11px; opacity: .85; border-top: 1px solid var(--vscode-editorWidget-border, #454545); }
  #clipParts .clipRow { display: flex; align-items: center; gap: 4px; padding: 1px 0; }
  #clipParts .clipRow span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #clipParts .clipRow.missing span { color: var(--vscode-editorWarning-foreground, #cca700); }
  #clipParts .clipRow button { padding: 0 5px; line-height: 1.2; }
  #clipParts .clipRow button.on { outline: 1px solid #ffd700; }
  #clipParts .clipRow.brushing span { color: #ffd700; }
  #relTileProps { display: none; }
  #relTileProps.on { display: block; }
  #clipParts .clipModes { display: flex; gap: 4px; padding: 2px 0 4px 12px; }
  #clipParts .clipModes button { padding: 0 6px; }
  #clipParts .clipModes button.on { outline: 1px solid #ffd700; }
  body.brushing #flat, body.brushing #view { cursor: crosshair; }
  #carBrush { position: fixed; display: none; border: 1px solid #fff; border-radius: 50%; pointer-events: none; box-shadow: 0 0 0 1px rgba(0,0,0,0.5); z-index: 20; }
  body.brushing #carBrush.on { display: block; }
  #clipNote.bad { color: var(--vscode-editorWarning-foreground, #cca700); }
  .lrow .ctag { font-size: 10px; opacity: .85; white-space: nowrap; color: var(--vscode-charts-blue, #75beff); }
  #secMirror b { font-weight: 600; }
  #mirNote { opacity: .75; font-size: 11px; white-space: normal; }
  #mirNote.bad { color: var(--vscode-errorForeground, #f48771); opacity: 1; }
  /* a linked mirror: its style follows the original (only the Mirror section can be used) */
  #styleCard.follows .ssec:not(#secMirror) { opacity: .5; pointer-events: none; }
  .lrow .mtag { font-size: 10px; opacity: .85; white-space: nowrap; color: var(--vscode-charts-green, #5eead4); }
  .lrow .mtag.bad { color: var(--vscode-errorForeground, #f48771); }
  #skinImage.on { display: flex; flex-direction: column; gap: 3px; }
  /* right-click menu on a layer row (it does not open the layer) */
  #layerMenu { position: fixed; display: none; z-index: 10; min-width: 170px; padding: 4px; background: var(--vscode-menu-background, #252526); color: var(--vscode-menu-foreground, #ccc); border: 1px solid var(--vscode-menu-border, #454545); border-radius: 4px; box-shadow: 0 4px 14px rgba(0,0,0,.5); }
  #layerMenu.on { display: block; }
  #layerMenu div { display: flex; justify-content: space-between; gap: 14px; padding: 4px 8px; border-radius: 3px; cursor: pointer; white-space: nowrap; }
  #layerMenu div:hover { background: var(--vscode-menu-selectionBackground, #04395e); color: var(--vscode-menu-selectionForeground, #fff); }
  #layerMenu div span { opacity: .6; }
  #layerMenu hr { border: 0; border-top: 1px solid var(--vscode-menu-separatorBackground, #454545); margin: 3px 0; }
  #skinPlace .grid, #skinRepeat .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 8px; margin: 2px 0; }
  #skinPlace .grid input[type=number], #skinRepeat .grid input[type=number] { width: 60px; }
  #styleCard input:disabled { opacity: .45; }
  body.skinning #hud { right: auto; left: 8px; top: calc(var(--skin-top) + 8px); max-width: calc(var(--skin-car) - 24px); }
  /* the top bar spans the window; the Render | JBeam | Skin switch sits on its left end */
  #skinbar { position: absolute; left: 0; right: 0; top: 0; min-height: 34px; box-sizing: border-box; padding: 4px 8px 4px 210px; display: none; gap: 6px; flex-wrap: wrap; align-items: center; background: var(--vscode-titleBar-activeBackground, #2d2d2d); border-bottom: 1px solid var(--vscode-panel-border, #444); }
  body.skinning #skinbar { display: flex; }
  body.skinning #modeSwitch { left: 8px; top: 4px; z-index: 4; }
  #skinbar > * { background: var(--vscode-editorWidget-background, #252526); padding: 3px 6px; border-radius: 3px; user-select: none; }
  #skinbar input[type=range] { width: 70px; vertical-align: middle; }
  #boxsel { position: absolute; display: none; border: 1px dashed #fff; background: rgba(255,255,255,.08); pointer-events: none; z-index: 4; }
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
<div id="carBrush"></div>
<div id="toolbar">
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
      <option value="lit">Lit (preview)</option>
    </select>
  </label>
  <label title="Vehicle paint (applies to materials that take the .pc paint: instanceDiffuse / colour palette)">Paint <input type="color" id="paintColor" value="#cccccc"> <button id="paintReset" type="button" title="Back to the .pc paint">Reset</button></label>
  <label><input type="checkbox" id="showMeshes" checked> Flexbodies</label>
  <label><input type="checkbox" id="showProps" checked> Props</label>
  <label title="SPOTLIGHT / POINTLIGHT props (position markers)"><input type="checkbox" id="showLights" checked> Lights</label>
  <label title="Spotlight direction and outer angle"><input type="checkbox" id="showCones"> Cones</label>
  <label><input type="checkbox" id="showNodes" checked> Nodes</label>
  <label><input type="checkbox" id="showBeams"> Beams</label>
  <label title="Collision / aero triangles: front face green (normal), yellow (NONCOLLIDABLE), cyan (pressure); back face magenta"><input type="checkbox" id="showTris"> Triangles</label>
  <label><input type="checkbox" id="colorByPart" checked> Colour by part</label>
  <label title="Flexbodies whose node groups are empty (the game does not draw them)"><input type="checkbox" id="showHidden"> Unbound</label>
</div>
<div id="modeSwitch" title="Render: the textured car. JBeam: edit one part, the rest fades out."><span data-mode="render" class="on">Render</span><span data-mode="jbeam">JBeam</span><span data-mode="skin">Skin</span></div>
<div id="editbar">
  <button id="partsBtn" type="button" title="Pick the part to edit from a list">Parts</button>
  <button id="pin" type="button" title="Keep this part focused while the cursor moves elsewhere">📌 Pin</button>
  <button id="frame" type="button" title="Point the camera at the focused part (F)">Frame</button>
  <label title="Opacity of the focused part's meshes">Part <input type="range" id="focusOpacity" min="0" max="100" value="60"></label>
  <label title="Opacity of all other meshes">Rest <input type="range" id="ctxOpacity" min="0" max="100" value="15"></label>
  <label title="Show the nodes and beams of other parts, dimmed"><input type="checkbox" id="ctxWire"> Other wire</label>
  <label title="Collision / aero triangles of this part (front face coloured by type, back face magenta)"><input type="checkbox" id="editTris"> Triangles</label>
  <label title="Node names"><input type="checkbox" id="showLabels" checked> Labels</label>
  <span class="seg" title="Gizmo: move (W), rotate (E), scale (R) the selected nodes"><button id="gmMove" type="button" class="on">Move</button><button id="gmRotate" type="button">Rotate</button><button id="gmScale" type="button">Scale</button></span>
  <label title="Rotate / scale around the selection's centre, or around the node clicked last">Pivot <select id="pivot"><option value="centre" selected>centre</option><option value="active">last clicked</option><option value="cursor">3D cursor (Ctrl+click)</option></select></label>
  <label title="Gizmo axes: the vehicle's X/Y/Z, or the selection's own (its longest spread first)">Axes <select id="gizmoAxes"><option value="vehicle" selected>vehicle</option><option value="selection">selection</option></select></label>
  <label title="Move each node's left/right partner (same name with l/r swapped, or the node at -x) mirrored"><input type="checkbox" id="mirrorX" checked> Mirror X</label>
  <button id="selAll" type="button" title="Select every node of this part (Ctrl+A). Shift+click adds/removes one node, Alt+drag selects a box.">All</button>
  <label title="Gizmo grid step (final positions snap to it)">Snap <select id="snap"><option value="0">off</option><option value="0.001" selected>1 mm</option><option value="0.005">5 mm</option><option value="0.01">1 cm</option><option value="0.05">5 cm</option></select></label>
</div>
<canvas id="flat"></canvas>
<div id="skinbar">
  <span title="Skin project file (.skin.json; default folder: <mod>/skins)"><button id="skinNew" type="button">New</button> <button id="skinOpen" type="button">Open…</button> <button id="skinSave" type="button">Save</button> <button id="skinSaveAs" type="button">Save as…</button></span>
  <span title="Write the colour, metallic and roughness PNGs into the project's folder (<project>/<name>/). Never over the current skin files.">Export <select id="skinSize"></select> <select id="skinData"><option value="red">data: red only</option><option value="grey">data: grey</option></select> <button id="skinExport" type="button" class="primary">Export PNG</button></span>
  <button id="skinRender" type="button" title="Pictures to look at (for you or an agent), into the project's <name>/renders/ folder: the flat skin plain and with the mask and layout (hidden meshes left out), and the car from the left, right, front, rear and top (lit if Lit car is on)">Render PNGs</button>
  <label title="Live quality: the size of the skin the car and the flat view show while you edit. Higher is sharper but slower to redraw and uses more memory. Exports always use the export size.">Live <select id="skinQuality"><option value="low">low</option><option value="medium">medium</option><option value="high">high</option><option value="native">native</option></select></label>
  <label title="Which map the flat view shows">View <select id="skinChannel"><option value="0">colour</option><option value="1">metallic</option><option value="2">roughness</option><option value="3">relief</option></select></label>
  <label title="The skin UV layout of the meshes"><input type="checkbox" id="gLayout" checked> Layout</label>
  <label title="Colour and opacity of the UV layout lines"><input type="color" id="gLineColor" value="#ffffff"> <input type="range" id="gLineOpacity" min="0" max="100" value="15"></label>
  <label title="Always contrasted layout lines: black over light skin, white over dark (white on white stays visible)"><input type="checkbox" id="gContrast"> Contrast</label>
  <label title="Darken where the game never shows a skin (the skin mask)"><input type="checkbox" id="gMask" checked> Mask</label>
  <button id="skinDrawOnPart" type="button" title="Draw on one part: click a part on the flat skin (hover shows it in yellow) or on the car. Selected layers go into a group clipped to that part (or a new empty one); new shapes go into it and show only on that part. Esc ends.">Draw on part</button>
  <button id="skinHideMesh" type="button" title="Hide a mesh from the skin editor (layout lines, mask, mirror, on-car picks): click it on the flat skin (hover shows it in yellow) or on the car. Only this view; the skin and the game are untouched. Esc ends.">Hide mesh</button>
  <button id="skinShowMeshes" type="button" title="Show the meshes hidden from the layout and mask again (remembered per vehicle)">Show hidden (0)</button>
  <button id="skinPairs" type="button" title="Which part each part mirrors onto (by name, by shape, or your fix; kept per vehicle)">Part pairs</button>
  <label title="The vehicle's current skin, faded under the canvas, to rebuild it"><input type="checkbox" id="gRef"> Reference <input type="range" id="gRefOpacity" min="0" max="100" value="50"></label>
  <label title="Show the car with studio lighting (metallic, roughness, clear coat)"><input type="checkbox" id="skinLit" checked> Lit car</label>
  <label title="Show the selection's handles (points, corners, rotate, fade, repeat) on the car and drag them there"><input type="checkbox" id="skinOnCar"> Edit on car</label>
  <button id="skinFit" type="button" title="Show the whole skin image">Fit</button>
  <label title="Show the editor's details and key help in the corner of the car view"><input type="checkbox" id="skinInfo"> Info</label>
</div>
<canvas id="flatOverlay"></canvas>
<div id="pairsBox"></div>
<canvas id="carOverlay"></canvas>
<div id="skinTools" title="Tools (keys in brackets). Shift while drawing: square / circle; Shift after a shape keeps the tool.">
  <button id="toolSelect" type="button" data-tool="select" title="Select and move (V). Shift+click adds; drag on an empty spot selects what is wholly inside the box. Handles: resize (Shift keeps proportions), rotate (Shift snaps to 15°), polygon/line points: click or box-select points (Shift adds), drag them together, G / S / R moves / scales / rotates them (X / Y: axis, type a number), Delete removes them; double-click a point to remove it, an edge to add one.">▸</button>
  <button id="toolRect" type="button" data-tool="rect" title="Rectangle (R): drag corner to corner">▭</button>
  <button id="toolEllipse" type="button" data-tool="ellipse" title="Ellipse (E): drag corner to corner">◯</button>
  <button id="toolPolygon" type="button" data-tool="polygon" title="Polygon (P): click points; click the first point, double-click or Enter to close; Backspace removes the last point">⬠</button>
  <button id="toolLine" type="button" data-tool="line" title="Line (L): drag from start to end">╱</button>
  <button id="toolText" type="button" data-tool="text" title="Text (T): click on the skin and type, or click a text to type in it. Esc, Ctrl+Enter or a click outside finishes. Any font of this computer, in the text's style." style="font: 700 14px Georgia, serif">T</button>
  <button id="toolImage" type="button" title="Paste a picture with Ctrl+V (copied image or screenshot), or click to pick a PNG, JPEG or WebP file (I). It is copied into the project when you save.">🖼</button>
  <hr>
  <button id="skinFlipH" type="button" title="Flip the selection left/right (Shift+H), in place">⇋</button>
  <button id="skinFlipV" type="button" title="Flip the selection upside down (Shift+V), in place">⇵</button>
  <button id="skinPointBox" type="button" title="Points box: with two or more points of a polygon/line selected, a box with scale and rotate handles around them">⬚</button>
  <hr>
  <button id="skinGuides" type="button" title="Rulers and guides: drag out of the top ruler for a horizontal guide, out of the left ruler for a vertical one. Click a guide to select it: drag it, turn it with its knob (Shift: 15° steps), arrows nudge, Delete or drag it onto a ruler removes it. Saved with the project, never exported. Shift+click: remove all guides.">#</button>
  <button id="skinSnap" type="button" title="Snap to guides: moved shapes snap their edges and centre, dragged points, corners and new shapes snap onto a guide (or where two cross). Hold Alt while dragging to place freely.">🧲</button>
  <hr>
  <button id="skinUndo" type="button" title="Undo (Ctrl+Z)">↶</button>
  <button id="skinRedo" type="button" title="Redo (Ctrl+Y / Ctrl+Shift+Z)">↷</button>
</div>
<div id="splitCar" class="skinSplit" title="Drag to resize the car and the skin; double-click: equal"></div>
<div id="splitDock" class="skinSplit" title="Drag to resize the layers panel; double-click: default"></div>
<div id="skinPanel">
  <div class="head"><b>Layers</b>
    <button id="layerUp" type="button" title="Raise the selected layers">▲</button>
    <button id="layerDown" type="button" title="Lower the selected layers">▼</button>
    <button id="layerDup" type="button" title="Duplicate (Ctrl+D)">⧉</button>
    <button id="layerDel" type="button" title="Delete (Del)">🗑</button>
    <button id="layerGroup" type="button" title="Group the selected layers (G)">Group</button>
    <button id="layerUngroup" type="button" title="Ungroup the selected groups (Shift+G)">Ungroup</button>
  </div>
  <div id="layerList"></div>
  <div id="paneSplit" title="Drag to resize the style pane; double-click: default size"></div>
  <div id="styleCard">
    <div class="ch" title="Click to fold or open the style pane"><span id="styleSwatch" class="lsw"></span><span id="styleTitle" class="grow"></span><span id="styleActs"><button id="styleCopy" type="button" title="Copy this layer's style: fill, pattern, fade, repeat, opacity (Ctrl+Alt+C)">Copy</button><button id="stylePaste" type="button" title="Paste the copied style onto the selected layers (Ctrl+Alt+V)">Paste</button><button id="styleClear" type="button" title="Take the effects off: pattern, fade, repeat; opacity back to 100 % (the colours stay)">Clear</button></span><button id="styleClose" type="button" title="Fold the style pane (it stays folded)">▾</button></div>
    <div id="styleNote"></div>
    <div class="ssec" id="secMirror" data-sec="mirror" title="A copy mirrored to the other side of the car (right-click a layer → Mirror to other side, or Shift+M)">
      <div class="sh"><span class="tw">▾</span><span class="st">Mirror</span></div>
      <div class="sb">
        <label id="mirLinkRow" title="Linked: the mirror follows its original (place, size, colour, effects) and can't be changed on its own. Unlinked: an ordinary layer you can change; linking again puts it back where the original says."><span><input type="checkbox" id="mirLinked"> Linked to <b id="mirOf"></b></span></label>
        <div id="mirNote"></div>
        <label id="mirReadsRow" title="Pictures read forwards on the other side of the car; or keep them truly mirrored">Picture <select id="mirReads"><option value="forwards">reads forwards</option><option value="mirrored">mirrored</option></select></label>
        <button id="mirGo" type="button"></button>
      </div>
    </div>
    <div class="ssec" id="secClip" data-sec="clip" title="Draw on parts: everything in a group shows only on the parts it is clipped to (Draw on part in the skin bar makes such a group; Shift+click there picks several)">
      <div class="sh"><span class="tw">▾</span><span class="st">Draw on part</span></div>
      <div class="sb">
        <div id="clipParts" title="The parts this group shows on (hover: outlined on the skin; ×: taken off, the last one makes the group whole-skin)"></div>
        <label title="Add a part the group shows on">Add <select id="clipAdd"></select></label>
        <div id="clipNote"></div>
      </div>
    </div>
    <div class="ssec" id="secText" data-sec="text" title="The selected text's type: any font of this computer, in any of its styles">
      <div class="sh"><span class="tw">▾</span><span class="st">Text</span></div>
      <div class="sb">
        <button id="textFont" type="button" title="Font: every font of this computer, each shown in its own face. Hover or ↑ ↓ to try one on the text; Enter or click keeps it, Esc goes back."></button>
        <div id="textFontNote"></div>
        <label title="The font's own styles (weights, widths, italics)">Style <select id="textStyle"></select></label>
        <div class="grid">
          <label title="Font size in pixels of the export height (dragging a corner handle changes it too)">Size <input type="number" id="textSize" min="1" step="1"></label>
          <label title="Letter spacing in 1/1000 of the size (like Photoshop's tracking)">Tracking <input type="number" id="textTrack" step="10"></label>
          <label title="Distance from one line to the next, % of the size">Lines % <input type="number" id="textLead" min="10" step="5"></label>
          <label title="Width of the letters, % (dragging a side handle changes it too)">Width % <input type="number" id="textWidth" min="5" step="5"></label>
        </div>
        <div class="row" id="textAlign"><span>Align</span><button type="button" data-align="left" title="Lines start at the left">Left</button><button type="button" data-align="center" title="Lines centred">Centre</button><button type="button" data-align="right" title="Lines end at the right">Right</button></div>
        <div class="row" title="A line around the letters, drawn under the fill (its metal and rough come from the fill)"><label><span><input type="checkbox" id="textOutlineOn"> Outline</span></label><input type="color" id="textOutlineColor" value="#ffffff" title="Outline colour"><input type="number" id="textOutlineW" min="1" step="1" title="Outline width, pixels of the export height"></div>
        <button id="textType" type="button" title="Type in this text on the skin (or double-click it there)">Type in it</button>
      </div>
    </div>
    <div class="ssec" id="skinBgProps"><div class="sb" style="padding-top:6px">
      <label title="Background material: colour">Colour <input type="color" id="skinColor" value="#ffffff"></label>
      <label title="Background metallic (0 = paint, 1 = metal)">Metal <input type="range" id="skinMetal" min="0" max="100" step="0.1" value="0"></label>
      <label title="Background roughness (0 = glossy, 1 = matte)">Rough <input type="range" id="skinRough" min="0" max="100" step="0.1" value="50"></label>
    </div></div>
    <div class="ssec" id="skinProps" data-sec="fill">
      <div class="sh"><span class="tw">▾</span><span class="st" id="fillLabel">Fill</span></div>
      <div class="sb">
        <div id="skinImage">
          <span id="imgInfo"></span>
          <label title="Off: the picture's own colours. On: the fill colour through the picture's alpha (e.g. a white logo painted navy). Metal and Rough always come from the fill."><span><input type="checkbox" id="imgTint"> Tint with the fill colour</span></label>
          <button id="imgAspect" type="button" title="Back to the picture's own proportions (keeps the height)">Reset proportions</button>
        </div>
        <label title="Saved materials (every project): picking one fills the selection and new shapes">Preset <select id="presetSelect"><option value="">choose…</option></select></label>
        <div class="row" title="Save the fill below (with its pattern) as a preset under this name">
          <input type="text" id="presetName" placeholder="preset name"> <button id="presetSave" type="button">Save</button> <button id="presetDel" type="button" title="Delete the chosen preset">🗑</button>
        </div>
        <label>Colour <input type="color" id="fillColor" value="#000714"></label>
        <label>Metal <input type="range" id="fillMetal" min="0" max="100" step="0.1" value="8"></label>
        <label>Rough <input type="range" id="fillRough" min="0" max="100" step="0.1" value="48"></label>
        <label title="Line width in pixels of the export height">Line width <input type="number" id="fillWidth" min="1" max="2000" value="16"></label>
      </div>
    </div>
    <div class="ssec" id="secPattern" data-sec="pattern">
      <div class="sh"><span class="tw">▾</span><span class="st">Pattern</span><input type="checkbox" class="sw" id="patOn" title="A tiled texture mixing the fill (where the tile is black) with the pattern material (where it is white), e.g. reflective film"></div>
      <div class="sb">
        <label title="The tile">Tile <select id="fillPattern">
          <option value="">none</option>
          <option value="builtin:prism">prism film</option>
          <option value="builtin:dots">dots</option>
          <option value="builtin:lines">lines</option>
          <option value="builtin:noise">noise</option>
          <option value="paste">picture: paste (Ctrl+V)…</option>
          <option value="file">picture: file…</option>
        </select></label>
        <div id="patternProps">
          <label title="Tile width in pixels of the export size">Tile size <input type="number" id="patSize" min="0.5" step="0.5" value="10"></label>
          <label title="Degrees, clockwise">Turn <input type="number" id="patRot" step="1" value="0"></label>
          <label title="Stretch the tile's darkest..brightest to the full fill..pattern range (on for a tile cut from a data map)"><span><input type="checkbox" id="patNorm" checked> Stretch to full range</span></label>
          <label title="Colour where the tile is white">Pattern colour <input type="color" id="patColor" value="#c0ef03"></label>
          <label title="Metallic where the tile is white">P. metal <input type="range" id="patMetal" min="0" max="100" step="0.1" value="98"></label>
          <label title="Roughness where the tile is white">P. rough <input type="range" id="patRough" min="0" max="100" step="0.1" value="98"></label>
        </div>
      </div>
    </div>
    <div class="ssec" id="secRelief" data-sec="relief">
      <div class="sh"><span class="tw">▾</span><span class="st">Relief</span><input type="checkbox" class="sw" id="relOn" title="Raise the layer like a thick sticker, or sink it like an engraving (the skin's normal map; see it with Lit on the car, or View: relief)"></div>
      <div class="sb">
        <label title="Where the relief's shape comes from">From <select id="relSource">
          <option value="shape">outline</option>
          <option value="pattern">fill pattern</option>
          <option value="tile">a tile of its own</option>
        </select></label>
        <div id="relTileProps">
          <label title="The relief's tile: its brightness is the height">Tile <select id="relTile">
            <option value="builtin:prism">prism film</option>
            <option value="builtin:dots">dots</option>
            <option value="builtin:lines">lines</option>
            <option value="builtin:noise">noise</option>
            <option value="paste">picture: paste (Ctrl+V)…</option>
            <option value="file">picture: file…</option>
          </select></label>
          <label title="Tile width in pixels of the export size">Tile size <input type="number" id="relTileSize" min="0.5" step="0.5" value="10"></label>
          <label title="Degrees, clockwise">Turn <input type="number" id="relTileRot" step="1" value="0"></label>
          <label title="Stretch the tile's darkest..brightest to the full height"><span><input type="checkbox" id="relTileNorm" checked> Stretch to full range</span></label>
        </div>
        <label title="Down: sunk into the paint (an engraving); up: raised (a thick sticker)">Height <input type="range" id="relHeight" min="-100" max="100" step="1" value="50"> <span id="relHeightVal"></span></label>
        <label title="How wide the slope at the outline is, in pixels of the export size (0: a sharp step)">Edge <input type="range" id="relEdge" min="0" max="40" step="0.5" value="3"> <span id="relEdgeVal"></span></label>
      </div>
    </div>
    <div class="ssec" id="skinFade" data-sec="fade" title="Fade the selected layers out along a line; drag the orange handles on the skin to set where it starts (filled) and ends">
      <div class="sh"><span class="tw">▾</span><span class="st">Fade</span><input type="checkbox" class="sw" id="fadeOn" title="Fade on / off"></div>
      <div class="sb">
        <label title="Opacity stops: position % along the line : opacity %, e.g. 0:100 80:60 100:0">Stops <input type="text" id="fadeStops" value="0:100 100:0"></label>
        <button id="fadeFlip" type="button" title="Swap where the fade starts and ends">⇄ Flip direction</button>
      </div>
    </div>
    <div class="ssec" id="skinRepeat" data-sec="repeat" title="Draw the selected layers several times along a line; drag the teal handle on the second copy to set the spacing">
      <div class="sh"><span class="tw">▾</span><span class="st">Repeat</span><input type="checkbox" class="sw" id="repOn" title="Repeat on / off"></div>
      <div class="sb"><div class="grid">
        <label title="Copies in all, the original included">Count <input type="number" id="repCount" min="1" max="1000" step="1" value="5"></label>
        <label title="Step to the next copy, pixels of the export size">Step X <input type="number" id="repX" step="0.1"></label>
        <label title="Step to the next copy, pixels of the export size">Step Y <input type="number" id="repY" step="0.1"></label>
      </div></div>
    </div>
    <div class="ssec" data-sec="opacity">
      <div class="sh"><span class="tw">▾</span><span class="st">Opacity</span></div>
      <div class="sb"><label>Opacity <input type="range" id="propOpacity" min="0" max="100" value="100"> <span id="propOpacityVal">100%</span></label></div>
    </div>
    <div class="ssec" id="skinPlace" data-sec="place" title="Exact placement in pixels of the export size (centre, size), rotation in degrees">
      <div class="sh"><span class="tw">▾</span><span class="st" id="placeLabel">Placement</span></div>
      <div class="sb"><div class="grid">
        <label>X <input type="number" id="propX" step="1"></label>
        <label>Y <input type="number" id="propY" step="1"></label>
        <label>W <input type="number" id="propW" step="1" min="1"></label>
        <label>H <input type="number" id="propH" step="1" min="1"></label>
        <label title="Degrees, clockwise (rectangles and ellipses; use the rotate handle for the rest)">Rot <input type="number" id="propRot" step="1"></label>
      </div><div class="row"><button id="placeFlipH" type="button" title="Flip left/right in place (Shift+H)">⇋ Flip H</button><button id="placeFlipV" type="button" title="Flip upside down in place (Shift+V)">⇵ Flip V</button></div></div>
    </div>
  </div>
</div>
<div id="layerMenu"></div>
<div id="labels"></div>
<div id="overview"><div class="head">Pick a part to edit (or put the text cursor in a .jbeam part)</div><input id="partFilter" type="text" placeholder="Filter parts"><div id="partList"></div></div>
<div id="card"></div>
<div id="boxsel"></div>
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
