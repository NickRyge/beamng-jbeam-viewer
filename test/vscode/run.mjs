// Launches the installed VS Code with this extension (throwaway profile, other extensions disabled),
// opens the mod workspace and runs test/vscode/suite.ts inside the extension host.
// Usage: npm run test:vscode   (env: BEAMNG_MOD_PATH, BEAMNG_TEST_CONFIG, VSCODE_PATH)
import * as esbuild from 'esbuild';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const localAppData = process.env.LOCALAPPDATA ?? '';
// Default: a clean, downloaded VS Code (cached in .vscode-test/) so the result doesn't depend on the
// user's install (which may be mid-update). Set VSCODE_PATH to test against a specific Code.exe.
const codeExe = process.env.VSCODE_PATH && fs.existsSync(process.env.VSCODE_PATH) ? process.env.VSCODE_PATH : undefined;
const modPath = process.env.BEAMNG_MOD_PATH ?? path.join(localAppData, 'BeamNG/BeamNG.drive/current/mods/unpacked/danish_police_live');

execFileSync(process.execPath, ['esbuild.mjs'], { cwd: root, stdio: 'inherit' });
await esbuild.build({
  entryPoints: [path.join(root, 'test/vscode/suite.ts')],
  outfile: path.join(root, 'dist-test/suite.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['vscode'],
  sourcemap: true,
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beamng-viewer-vscode-'));
const resultFile = path.join(tmp, 'result.json');
// a scratch mod for the live-reload test (never touch the user's files)
const scratch = path.join(tmp, 'scratch_mod');
const reloadPc = path.join(scratch, 'vehicles', 'etk800', 'reload_test.pc');
fs.mkdirSync(path.dirname(reloadPc), { recursive: true });
fs.writeFileSync(reloadPc, JSON.stringify({ format: 2, model: 'etk800', mainPartName: 'etk800', parts: {} }, null, 2));
const workspaceFile = path.join(tmp, 'test.code-workspace');
fs.writeFileSync(workspaceFile, JSON.stringify({ folders: [{ path: modPath }, { path: scratch }] }, null, 2));
let code = 1;
try {
  code = await runTests({
    ...(codeExe ? { vscodeExecutablePath: codeExe } : { version: 'stable' }),
    extensionDevelopmentPath: root,
    extensionTestsPath: path.join(root, 'dist-test/suite.js'),
    extensionTestsEnv: { BEAMNG_VIEWER_AGENT_PORT: '0', BEAMNG_TEST_RESULT: resultFile, BEAMNG_TEST_CONFIG: process.env.BEAMNG_TEST_CONFIG ?? '', BEAMNG_TEST_RELOAD_PC: reloadPc },
    launchArgs: [
      workspaceFile,
      '--disable-extensions',
      `--user-data-dir=${path.join(tmp, 'user')}`,
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
    ],
  });
} catch (e) {
  console.error('VS Code test run failed:', e);
}
if (fs.existsSync(resultFile)) console.log(fs.readFileSync(resultFile, 'utf8'));
else console.log('No result file: the extension host probably crashed before the suite finished.');
const hostLogs = path.join(tmp, 'user', 'logs');
if (fs.existsSync(hostLogs)) {
  for (const f of fs.readdirSync(hostLogs, { recursive: true })) {
    const p = path.join(hostLogs, String(f));
    if (String(f).endsWith('main.log') && fs.statSync(p).isFile()) {
      const crash = fs.readFileSync(p, 'utf8').split('\n').filter((l) => /crash|exited with code: [1-9]/.test(l));
      if (crash.length) console.log('main.log:\n' + crash.join('\n'));
    }
  }
}
process.exit(code);
