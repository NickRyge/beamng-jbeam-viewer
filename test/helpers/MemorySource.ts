import { createHash } from 'node:crypto';
import type { IFileSource, SourceKind } from '../../src/vfs/types';
import { normalizeVPath, vkey } from '../../src/vfs/vpath';

/** In-memory IFileSource for unit tests. */
export class MemorySource implements IFileSource {
  readonly id: string;
  private files = new Map<string, { vpath: string; data: Buffer }>();

  constructor(
    readonly label: string,
    readonly kind: SourceKind,
    readonly priority: number,
    files: Record<string, string | Uint8Array>,
  ) {
    this.id = `mem:${label}`;
    for (const [p, c] of Object.entries(files)) {
      const vpath = normalizeVPath(p);
      this.files.set(vkey(vpath), { vpath, data: Buffer.from(c) });
    }
  }

  get fileCount() {
    return this.files.size;
  }
  list(prefixKey: string) {
    return [...this.files.entries()].filter(([k]) => k.startsWith(prefixKey)).map(([, f]) => f.vpath);
  }
  has(vpath: string) {
    return this.files.has(vkey(vpath));
  }
  async read(vpath: string) {
    const f = this.files.get(vkey(vpath));
    if (!f) throw new Error(`missing ${vpath}`);
    return f.data;
  }
  async readPrefix(vpath: string, bytes: number) {
    return (await this.read(vpath)).subarray(0, bytes);
  }
  async fingerprint(vpath: string) {
    const f = this.files.get(vkey(vpath));
    if (!f) throw new Error(`missing ${vpath}`);
    return 'm' + createHash('sha1').update(f.data).digest('hex');
  }
  /** Test helper: replace a file's content. */
  write(p: string, content: string) {
    const vpath = normalizeVPath(p);
    this.files.set(vkey(vpath), { vpath, data: Buffer.from(content) });
  }
  dispose() {}
}
