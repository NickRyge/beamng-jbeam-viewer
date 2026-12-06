// Runs INSIDE a real VS Code extension host (see run.mjs). Throws = test failure.
// A crash of the extension host fails the run too (non-zero exit code).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import * as vscode from 'vscode';
import type { TestApi } from '../../src/extension';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A valid w×h PNG, opaque white (for placing a real picture through the host). */
function solidPng(w: number, h: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h, 0xff);
  for (let y = 0; y < h; y++) raw[y * (w * 4 + 1)] = 0; // filter: none
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function waitFor(pred: () => boolean, timeout: number, what: string): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeout) throw new Error(`Timed out waiting for ${what}`);
    await sleep(200);
  }
}

export async function run(): Promise<void> {
  const result: Record<string, unknown> = { steps: [] as string[] };
  const step = (s: string) => (result.steps as string[]).push(`${new Date().toISOString()} ${s}`);
  const resultFile = process.env.BEAMNG_TEST_RESULT;
  try {
    const ext = vscode.extensions.getExtension('local.beamng-jbeam-viewer');
    if (!ext) throw new Error('Extension local.beamng-jbeam-viewer not found');
    const api = ((await ext.activate()) as { testApi: TestApi }).testApi;
    step('activated');

    // the startup path that crashed: sidebar view -> mount + catalog + background indexing
    await vscode.commands.executeCommand('workbench.view.extension.beamngViewer');
    await waitFor(() => api.logLines.some((l) => l.startsWith('Indexed /vehicles/common/')), 120_000, 'background indexing');
    step('sidebar + background indexing done');

    for (const [model, config] of [
      ['etk800', process.env.BEAMNG_TEST_CONFIG ?? '/vehicles/etk800/854_politi_patrol_A.pc'],
      ['vivace', undefined],
    ] as Array<[string, string | undefined]>) {
      await api.openViewer(model, config);
      await waitFor(() => api.panels().length > 0 && api.panels().every((p) => p.ready), 60_000, 'webview ready');
      await waitFor(() => api.logLines.some((l) => l.startsWith('Meshes:')), 60_000, 'meshes posted');
      await sleep(6000); // textures + a few frames
      step(`opened ${model} ${config ?? '(defaults)'}`);
      const errors = api.panels().flatMap((p) => p.webviewErrors);
      if (errors.length) throw new Error(`Webview reported errors for ${model}:\n${errors.join('\n')}`);
      const hostErrors = api.logLines.filter((l) => l.startsWith('ERROR'));
      if (hostErrors.length) throw new Error(`Host logged errors:\n${hostErrors.join('\n')}`);
      api.closeViewers();
      api.logLines.length = 0;
    }
    // edit mode: the jbeam text cursor drives the viewer's focus
    const modPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const spotFile = modPath && `${modPath}/vehicles/etk800/etk800_politi_spotlight.jbeam`;
    if (spotFile && fs.existsSync(spotFile)) {
      await api.openViewer('etk800', process.env.BEAMNG_TEST_CONFIG || '/vehicles/etk800/854_politi_patrol_A.pc');
      await waitFor(() => api.panels().length > 0 && api.panels().every((p) => p.ready), 60_000, 'edit viewer ready');
      await waitFor(() => api.logLines.some((l) => l.startsWith('Meshes:')), 60_000, 'edit viewer meshes');
      const focusLog = () => api.panels()[0]!.focusLog;
      api.setEditMode(true);
      await waitFor(() => focusLog().length > 0, 10_000, 'first focus');
      const doc = await vscode.workspace.openTextDocument(spotFile);
      const ed = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false });
      const lines = doc.getText().split(/\r?\n/);
      const nodeLine = lines.findIndex((l, i) => i > lines.findIndex((x) => /"etk800_politi_spotlight"\s*:/.test(x)) && /\["polSpot/.test(l));
      if (nodeLine < 0) throw new Error('no polSpot node row in the spotlight part');
      ed.selection = new vscode.Selection(nodeLine, 8, nodeLine, 8);
      await waitFor(() => focusLog().some((f) => f.startsWith('etk800_politi_spotlight cursor:1n')), 10_000, `focus on the spotlight node row (log: ${focusLog().join(' | ')})`);
      // outside any part
      ed.selection = new vscode.Selection(0, 0, 0, 0);
      await waitFor(() => focusLog().some((f) => f.startsWith('none: The cursor is not inside a part')), 10_000, 'no focus outside parts');
      // picking the part in the viewer's overview focuses it and shows its definition, without a second editor
      const n = focusLog().length;
      api.focusPart('/etk800_body/etk800_lightbar/politi_roofspot/etk800_politi_spotlight');
      await waitFor(() => focusLog().slice(n).some((f) => f.startsWith('etk800_politi_spotlight')), 10_000, 'focus from the overview');
      await sleep(500);
      const copies = vscode.window.visibleTextEditors.filter((e) => e.document.uri.fsPath === doc.uri.fsPath).length;
      if (copies !== 1) throw new Error(`expected the spotlight jbeam open once, found ${copies} editors`);
      // typing a coordinate (unsaved) updates the viewer live; the buffer is reverted, never saved
      api.logLines.length = 0;
      const row = doc.lineAt(nodeLine);
      const m = /(\["polSpot\w*",\s*)(-?[\d.]+)/.exec(row.text);
      if (!m) throw new Error(`unexpected node row: ${row.text}`);
      const start = row.range.start.translate(0, m.index + m[1]!.length);
      const t0 = Date.now();
      await ed.edit((b) => b.replace(new vscode.Range(start, start.translate(0, m[2]!.length)), String(Number(m[2]) + 0.25)));
      try {
        await waitFor(() => api.logLines.some((l) => l.startsWith('Updated etk800 from etk800_politi_spotlight.jbeam')), 10_000, 'live update from unsaved text');
        step(`live update from unsaved text after ${Date.now() - t0} ms (${api.logLines.find((l) => l.startsWith('Updated'))})`);
        if (api.logLines.some((l) => l.startsWith('Meshes:'))) throw new Error('live update reloaded the meshes');
      } finally {
        await vscode.window.showTextDocument(doc);
        await vscode.commands.executeCommand('workbench.action.files.revert');
      }
      if (doc.isDirty) throw new Error('could not revert the spotlight jbeam');
      // gizmo release: the host writes the moved node into the buffer (unsaved), then the live update runs
      const rowMatch = /\["(polSpot\w*)",\s*(-?[\d.]+)/.exec(doc.lineAt(nodeLine).text)!;
      const nodeId = rowMatch[1]!;
      const oldX = Number(rowMatch[2]);
      api.logLines.length = 0;
      const before = doc.getText();
      try {
        await api.moveNode(nodeId, [0.1, 0, 0]);
        await waitFor(() => api.logLines.some((l) => l.startsWith(`Moved ${nodeId} in etk800_politi_spotlight`)), 10_000, 'node written');
        await waitFor(() => api.logLines.some((l) => l.startsWith('Updated etk800 from etk800_politi_spotlight.jbeam')), 10_000, 'live update after the move');
        if (!doc.isDirty || doc.getText() === before) throw new Error('the move did not change the buffer');
        const newX = Number(/\["polSpot\w*",\s*(-?[\d.]+)/.exec(doc.lineAt(nodeLine).text)![1]);
        if (Math.abs(newX - (oldX + 0.1)) > 1e-6) throw new Error(`expected X ${oldX} + 0.1, got ${newX}`);
        step(`gizmo move wrote ${nodeId}: ${doc.lineAt(nodeLine).text.trim()}`);
      } finally {
        await vscode.window.showTextDocument(doc);
        await vscode.commands.executeCommand('workbench.action.files.revert');
      }
      if (doc.isDirty) throw new Error('could not revert the spotlight jbeam after the move');
      const errors = api.panels().flatMap((p) => p.webviewErrors);
      if (errors.length) throw new Error(`Webview errors in edit mode:\n${errors.join('\n')}`);
      step(`edit mode follows the text cursor (${focusLog().join(' | ')})`);
      api.setEditMode(false);
      api.closeViewers();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      api.logLines.length = 0;
    }
    // skin editor files (S1b): save + export + open through the real host, dialogs answered into a temp folder
    {
      await api.openViewer('etk800', process.env.BEAMNG_TEST_CONFIG || '/vehicles/etk800/854_politi_patrol_A.pc');
      await waitFor(() => api.panels().length > 0 && api.panels().every((p) => p.ready), 60_000, 'skin viewer ready');
      await waitFor(() => api.logLines.some((l) => l.startsWith('Meshes:')), 60_000, 'skin viewer meshes');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beamng-skin-'));
      try {
        const project = path.join(dir, 'vs_test.skin.json');
        // S3: place a picture through the real dialog path; saving copies it into vs_test/images/
        const logo = path.join(dir, 'POLITI logo.png');
        fs.writeFileSync(logo, solidPng(64, 32));
        api.answerSkinDialogs({ save: project, open: project, image: logo });
        api.skinCommand('image');
        await waitFor(() => api.logLines.some((l) => l.includes('skin image placed: POLITI_logo.png 64×32')), 20_000, 'skin image placed');
        api.skinCommand('export', { width: 1024, data: 'red' });
        await waitFor(() => api.logLines.some((l) => l.startsWith('Exported skin 1024×')), 60_000, 'skin export');
        const saved = JSON.parse(fs.readFileSync(project, 'utf8')) as { name: string; vehicle: string; width: number; height: number };
        if (saved.name !== 'vs_test' || saved.vehicle !== 'etk800' || saved.width !== 1024) throw new Error(`unexpected project file ${JSON.stringify(saved)}`);
        for (const f of ['vs_test.png', 'vs_test_metallic.png', 'vs_test_roughness.png']) {
          const b = fs.readFileSync(path.join(dir, 'vs_test', f));
          const w = b.readUInt32BE(16);
          const h = b.readUInt32BE(20);
          if (b.readUInt32BE(0) !== 0x89504e47 || w !== 1024 || h !== saved.height) throw new Error(`${f}: not a ${1024}×${saved.height} PNG (${w}×${h})`);
        }
        const layers = (JSON.parse(fs.readFileSync(project, 'utf8')) as { layers: Array<{ type: string; file?: string }> }).layers;
        if (!layers.some((l) => l.type === 'image' && l.file === 'POLITI_logo.png')) throw new Error(`no image layer saved: ${JSON.stringify(layers)}`);
        if (!fs.readFileSync(path.join(dir, 'vs_test', 'images', 'POLITI_logo.png')).equals(fs.readFileSync(logo))) throw new Error('the picture was not copied into vs_test/images/');
        // the undo steps are saved next to the project (placing the picture was one)
        const hist = JSON.parse(fs.readFileSync(path.join(dir, 'vs_test', 'history.json'), 'utf8')) as { undo: unknown[] };
        if (!hist.undo.length) throw new Error('no undo steps in vs_test/history.json');
        api.skinCommand('open');
        await waitFor(() => api.logLines.some((l) => l.startsWith('Opened skin project')), 10_000, 'skin project opened');
        const opened = api.logLines.find((l) => l.startsWith('Opened skin project'))!;
        if (opened.includes('not found')) throw new Error(`pictures missing on open: ${opened}`);
        if (!/; [1-9]\d* undo step\(s\) saved with it$/.test(opened)) throw new Error(`the history file was not read on open: ${opened}`);
        // Ctrl+V reaches the webview through VS Code's paste command (text on the clipboard: "no picture")
        const clip = await vscode.env.clipboard.readText();
        await vscode.env.clipboard.writeText('not a picture');
        try {
          // like a user who clicked into the viewer: the paste command only goes to a focused webview
          api.focusViewer();
          await new Promise((r) => setTimeout(r, 500));
          await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
          await waitFor(() => api.logLines.some((l) => l.includes('skin paste: no picture on the clipboard')), 10_000, 'paste reaches the skin editor');
          // paste layers through the real clipboard: the text Ctrl+C writes (the saved image layer with its picture).
          // Copy itself needs a real key press (Chromium user activation), so it is covered by the browser e2e test.
          const proj = JSON.parse(fs.readFileSync(project, 'utf8')) as { layers: unknown[] };
          const pic = fs.readFileSync(path.join(dir, 'vs_test', 'images', 'POLITI_logo.png')).toString('base64');
          await vscode.env.clipboard.writeText(JSON.stringify({ 'beamng-skin-layers': 1, vehicle: 'etk800', layers: proj.layers, images: { 'POLITI_logo.png': pic } }));
          api.skinSelectAll();
          await new Promise((r) => setTimeout(r, 300));
          await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
          await waitFor(() => api.logLines.some((l) => l.includes('skin paste: 1 layer(s)')), 10_000, 'layers pasted').catch((e: Error) => {
            throw new Error(`${e.message}; recent log:\n${api.logLines.slice(-12).join('\n')}`);
          });
          if (!api.logLines.some((l) => l.startsWith('Skin layers pasted with 1 picture(s)'))) throw new Error('the pasted picture did not reach the host');
        } finally {
          await vscode.env.clipboard.writeText(clip);
        }
        step('clipboard: paste of a picture and of copied layers (with their picture) reach the skin editor');
        // performance probe in the real window: drag a shape for 3 s
        api.skinProbe(2000);
        await waitFor(() => api.logLines.some((l) => l.includes('skin probe (')), 40_000, 'skin probe');
        step(api.logLines.find((l) => l.includes('skin probe ('))!);
        // the agent (MCP) server: a real HTTP client, as Claude Code would connect, through to the skin editor
        const agent = api.agentServer();
        if (!agent) throw new Error('the agent (MCP) server is not listening');
        let rpcId = 0;
        const rpc = async (method: string, params: Record<string, unknown> = {}): Promise<any> => {
          const res = await fetch(agent.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${agent.token}` },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
          });
          const body = (await res.json()) as { result?: any; error?: { message: string } };
          if (!res.ok || body.error) throw new Error(`MCP ${method}: ${res.status} ${body.error?.message ?? ''}`);
          return body.result;
        };
        const tool = async (name: string, args: Record<string, unknown> = {}) => {
          const r = await rpc('tools/call', { name, arguments: args });
          if (r.isError) throw new Error(`MCP ${name}: ${r.content[0].text}`);
          return r.content as Array<{ type: string; text?: string; data?: string }>;
        };
        const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'vscode-test', version: '1' } });
        if (init.serverInfo.name !== 'beamng-skin') throw new Error(`MCP initialize: ${JSON.stringify(init)}`);
        const state = JSON.parse((await tool('get_editor_state'))[0]!.text!) as { project: { name: string }; outline: unknown[] };
        if (state.project.name !== 'vs_test') throw new Error(`MCP get_editor_state: ${JSON.stringify(state.project)}`);
        const parts = JSON.parse((await tool('list_parts'))[0]!.text!) as { parts: Array<{ mesh: string; centre: [number, number] }> };
        if (!parts.parts.length) throw new Error('MCP list_parts: no parts');
        const [pu, pv] = parts.parts[0]!.centre;
        const made = JSON.parse((await tool('edit_skin', { ops: [{ op: 'add', ref: 'a', layer: { type: 'shape', kind: 'rect', name: 'agent test', box: { x: pu, y: pv, w: 0.01, h: 0.01 }, material: { color: '#00ff00' } } }] }))[0]!.text!) as { refs: { a: string } };
        const covers = JSON.parse((await tool('layer_parts', { ids: [made.refs.a] }))[0]!.text!) as Array<{ parts: Array<{ part: string }> }>;
        if (covers[0]!.parts[0]!.part !== parts.parts[0]!.mesh) throw new Error(`MCP layer_parts: ${JSON.stringify(covers)} (expected ${parts.parts[0]!.mesh})`);
        const pics = await tool('render_skin', { views: ['flat', 'left'], width: 256 });
        if (pics.filter((c) => c.type === 'image' && c.data?.startsWith('iVBOR')).length !== 2) throw new Error('MCP render_skin: no PNGs');
        await tool('undo');
        const after = JSON.parse((await tool('get_editor_state'))[0]!.text!) as { outline: Array<{ id: string }> };
        if (after.outline.some((o) => o.id === made.refs.a)) throw new Error('MCP undo: the layer is still there');
        step(`agent (MCP) server: ${parts.parts.length} parts, edit / layer_parts / render / undo through ${agent.url}`);
        const errors = api.panels().flatMap((p) => p.webviewErrors);
        if (errors.length) throw new Error(`Webview errors in the skin editor:\n${errors.join('\n')}`);
        const problems = api.logLines.filter((l) => l.startsWith('ERROR') || l.startsWith('WARN skin'));
        if (problems.length) throw new Error(`Host problems in the skin editor:\n${problems.join('\n')}`);
        step(`skin editor: ${api.logLines.find((l) => l.startsWith('Exported skin'))}`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      api.closeViewers();
      api.logLines.length = 0;
    }
    // live reload: edit a scratch .pc (in a second workspace folder) while its viewer is open
    const reloadPc = process.env.BEAMNG_TEST_RELOAD_PC;
    if (reloadPc) {
      await api.openViewer('etk800', '/vehicles/etk800/reload_test.pc');
      await waitFor(() => api.panels().length > 0 && api.panels().every((p) => p.ready), 60_000, 'reload viewer ready');
      await waitFor(() => api.logLines.some((l) => l.startsWith('Meshes:')), 60_000, 'reload viewer meshes');
      api.logLines.length = 0;
      fs.writeFileSync(reloadPc, JSON.stringify({ format: 2, model: 'etk800', mainPartName: 'etk800', parts: { etk800_body: 'etk800_body_sedan' } }, null, 2));
      await waitFor(() => api.logLines.some((l) => l.startsWith('Files changed: reload_test.pc')), 30_000, 'file change noticed');
      await waitFor(() => api.logLines.some((l) => l.startsWith('Loaded etk800 /vehicles/etk800/reload_test.pc')), 60_000, 'vehicle reloaded');
      await waitFor(() => api.logLines.some((l) => l.startsWith('Meshes:')), 60_000, 'meshes re-posted');
      await sleep(3000);
      const errors = api.panels().flatMap((p) => p.webviewErrors);
      if (errors.length) throw new Error(`Webview errors after live reload:\n${errors.join('\n')}`);
      if (api.logLines.some((l) => l.startsWith('ERROR'))) throw new Error(`Host errors after live reload:\n${api.logLines.filter((l) => l.startsWith('ERROR')).join('\n')}`);
      step('live reload of an edited .pc');
      api.closeViewers();
    }
    result.ok = true;
  } catch (e) {
    result.ok = false;
    result.error = e instanceof Error ? (e.stack ?? e.message) : String(e);
    throw e;
  } finally {
    if (resultFile) fs.writeFileSync(resultFile, JSON.stringify(result, null, 2));
  }
}
