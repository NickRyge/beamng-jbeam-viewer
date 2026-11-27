// Runs INSIDE a real VS Code extension host (see run.mjs). Throws = test failure.
// A crash of the extension host fails the run too (non-zero exit code).
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import type { TestApi } from '../../src/extension';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
    result.ok = true;
  } catch (e) {
    result.ok = false;
    result.error = e instanceof Error ? (e.stack ?? e.message) : String(e);
    throw e;
  } finally {
    if (resultFile) fs.writeFileSync(resultFile, JSON.stringify(result, null, 2));
  }
}
