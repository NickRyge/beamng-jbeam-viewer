import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IFileSource, SourceKind } from './types';
import { normalizeVPath, vkey } from './vpath';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.vscode', '.claude']);

/** An unpacked folder laid out like the game root (contains e.g. `vehicles/`). */
export class LooseDirSource implements IFileSource {
  readonly id: string;
  readonly label: string;
  private files = new Map<string, { vpath: string; abs: string }>();

  private constructor(
    readonly root: string,
    readonly kind: SourceKind,
    readonly priority: number,
  ) {
    this.id = path.resolve(root);
    this.label = path.basename(root);
  }

  static async open(root: string, kind: SourceKind, priority: number): Promise<LooseDirSource> {
    const src = new LooseDirSource(root, kind, priority);
    await src.index(src.id, '');
    return src;
  }

  private async index(absDir: string, rel: string): Promise<void> {
    const entries = await fs.promises.readdir(absDir, { withFileTypes: true });
    for (const e of entries) {
      const abs = path.join(absDir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await this.index(abs, r);
      } else if (e.isFile()) {
        const vpath = normalizeVPath(r);
        this.files.set(vkey(vpath), { vpath, abs });
      }
    }
  }

  get fileCount(): number {
    return this.files.size;
  }

  list(prefixKey: string): string[] {
    const out: string[] = [];
    for (const [k, f] of this.files) if (k.startsWith(prefixKey)) out.push(f.vpath);
    return out;
  }

  has(vpath: string): boolean {
    return this.files.has(vkey(vpath));
  }

  /** Absolute disk path for a VPath (loose sources only), used for jump-to-source. */
  absPath(vpath: string): string | undefined {
    return this.files.get(vkey(vpath))?.abs;
  }

  async read(vpath: string): Promise<Buffer> {
    const f = this.files.get(vkey(vpath));
    if (!f) throw new Error(`Not found in ${this.label}: ${vpath}`);
    return fs.promises.readFile(f.abs);
  }

  async fingerprint(vpath: string): Promise<string> {
    const f = this.files.get(vkey(vpath));
    if (!f) throw new Error(`Not found in ${this.label}: ${vpath}`);
    const st = await fs.promises.stat(f.abs);
    return `f${Math.trunc(st.mtimeMs)}-${st.size}`;
  }

  dispose(): void {
    this.files.clear();
  }
}
