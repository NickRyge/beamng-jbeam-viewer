/**
 * Runs the real webview bundle (dist/webview.js) with the real page HTML in headless Chrome/Edge,
 * and plays host messages into it exactly like VS Code would. Records page errors, console errors
 * and everything the webview sends back.
 *
 * Browser: BEAMNG_TEST_BROWSER, else installed Chrome, else Edge. No download needed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { HostToWebview, WebviewToHost } from '../../src/protocol/messages';
import { viewerHtml } from '../../src/viewer/html';

const ROOT = path.resolve(__dirname, '../..');
const ORIGIN = 'https://viewer.test';

const CANDIDATES = [
  process.env.BEAMNG_TEST_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

export function findBrowser(): string | undefined {
  return CANDIDATES.find((p): p is string => !!p && fs.existsSync(p));
}

/** Typed arrays don't survive page.evaluate; send them as base64 and rebuild them in the page. */
function encode(v: unknown): unknown {
  if (ArrayBuffer.isView(v)) {
    const b = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    return { __ta: v.constructor.name, b64: b.toString('base64') };
  }
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = encode(x);
    return o;
  }
  return v;
}

const INIT_SCRIPT = `
window.__decode = function decode(v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && v.__ta) {
    const bin = atob(v.b64); const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new globalThis[v.__ta](u8.buffer);
  }
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = decode(v[k]); return o; }
  return v;
};
window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__toHost(m), getState: () => undefined, setState: () => {} });
`;

export interface ViewerState {
  errors: string[];
  loaded: boolean;
  visibleNodes: number;
  visibleBeams: number;
  counts: { flexbodies: number; props: number; lights: number };
  meshStatus: string;
  diagnostics: number;
  treeRows: number;
  materials: Record<string, { transparent: boolean; depthWrite: boolean }>;
  layer: string;
}

export class WebviewHarness {
  readonly fromWebview: WebviewToHost[] = [];
  readonly pageErrors: string[] = [];
  readonly consoleErrors: string[] = [];
  private onMessage?: (m: WebviewToHost) => void;

  private constructor(
    private readonly browser: Browser,
    readonly page: Page,
  ) {}

  static async open(): Promise<WebviewHarness> {
    const exe = findBrowser();
    if (!exe) throw new Error('No Chrome/Edge found; set BEAMNG_TEST_BROWSER');
    const bundle = path.join(ROOT, 'dist/webview.js');
    if (!fs.existsSync(bundle)) throw new Error('dist/webview.js missing; run npm run build');
    const browser = await chromium.launch({
      executablePath: exe,
      headless: true,
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const h = new WebviewHarness(browser, page);
    page.on('pageerror', (e) => h.pageErrors.push(e.stack ?? e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') h.consoleErrors.push(m.text());
    });
    await page.exposeFunction('__toHost', (m: WebviewToHost) => {
      h.fromWebview.push(m);
      h.onMessage?.(m);
    });
    await page.addInitScript(INIT_SCRIPT);
    await page.route(`${ORIGIN}/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/webview.js') {
        await route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(bundle) });
      } else {
        await route.fulfill({
          contentType: 'text/html',
          body: viewerHtml({ cspSource: ORIGIN, scriptUri: `${ORIGIN}/webview.js`, nonce: 'testnonce' }),
        });
      }
    });
    await page.goto(`${ORIGIN}/index.html`);
    await page.waitForFunction(() => !!(window as unknown as { __beamngViewer?: unknown }).__beamngViewer);
    return h;
  }

  /** Called for every message the webview sends (e.g. texture/request). */
  handle(fn: (m: WebviewToHost) => void): void {
    this.onMessage = fn;
  }

  async send(msg: HostToWebview): Promise<void> {
    await this.page.evaluate((m) => {
      const w = window as unknown as { __decode: (v: unknown) => unknown };
      window.postMessage(w.__decode(m), '*');
    }, encode(msg) as object);
  }

  /** Wait until the page has rendered 
 more animation frames (after all queued messages). */
  async nextFrames(n: number): Promise<void> {
    await this.page.evaluate(
      (count) =>
        new Promise<void>((resolve) => {
          let left = count;
          const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
          requestAnimationFrame(tick);
        }),
      n,
    );
  }

  async state(): Promise<ViewerState> {
    return this.page.evaluate(() => (window as unknown as { __beamngViewer: { state(): ViewerState } }).__beamngViewer.state());
  }

  async waitFor(pred: string, timeout = 30_000): Promise<void> {
    await this.page.waitForFunction(`(() => { const s = window.__beamngViewer.state(); return ${pred}; })()`, undefined, { timeout });
  }

  /** Everything that went wrong in the page: uncaught errors, console errors, error logs sent to the host. */
  problems(): string[] {
    const logged = this.fromWebview.filter((m) => m.type === 'log' && m.level === 'error').map((m) => (m as { message: string }).message);
    return [...this.pageErrors, ...this.consoleErrors, ...logged];
  }

  async screenshot(name: string): Promise<string> {
    const dir = path.join(ROOT, 'test-output');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    await this.page.screenshot({ path: file });
    return file;
  }

  async close(): Promise<void> {
    await this.browser.close();
  }
}
