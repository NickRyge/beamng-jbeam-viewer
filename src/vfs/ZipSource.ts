import * as path from 'node:path';
import * as yauzl from 'yauzl';
import type { IFileSource, SourceKind } from './types';
import { normalizeVPath, vkey } from './vpath';

/**
 * A zip archive laid out like the game root (entries like `vehicles/etk800/...`).
 * Only the central directory is read on open; entries are inflated on demand.
 * Never extracts the whole archive (vanilla zips reach 600+ MB).
 */
export class ZipSource implements IFileSource {
  readonly id: string;
  readonly label: string;
  private entries = new Map<string, { vpath: string; entry: yauzl.Entry }>();

  private constructor(
    private zip: yauzl.ZipFile,
    zipPath: string,
    readonly kind: SourceKind,
    readonly priority: number,
  ) {
    this.id = path.resolve(zipPath);
    this.label = path.basename(zipPath);
  }

  static open(zipPath: string, kind: SourceKind, priority: number): Promise<ZipSource> {
    return new Promise((resolve, reject) => {
      yauzl.open(zipPath, { lazyEntries: true, autoClose: false }, (err, zip) => {
        if (err || !zip) return reject(err ?? new Error(`Cannot open ${zipPath}`));
        const src = new ZipSource(zip, zipPath, kind, priority);
        zip.on('entry', (entry: yauzl.Entry) => {
          if (!entry.fileName.endsWith('/')) {
            const vpath = normalizeVPath(entry.fileName);
            src.entries.set(vkey(vpath), { vpath, entry });
          }
          zip.readEntry();
        });
        zip.once('end', () => resolve(src));
        zip.once('error', reject);
        zip.readEntry();
      });
    });
  }

  get fileCount(): number {
    return this.entries.size;
  }

  list(prefixKey: string): string[] {
    const out: string[] = [];
    for (const [k, e] of this.entries) if (k.startsWith(prefixKey)) out.push(e.vpath);
    return out;
  }

  has(vpath: string): boolean {
    return this.entries.has(vkey(vpath));
  }

  read(vpath: string): Promise<Buffer> {
    const e = this.entries.get(vkey(vpath));
    if (!e) return Promise.reject(new Error(`Not found in ${this.label}: ${vpath}`));
    return new Promise((resolve, reject) => {
      this.zip.openReadStream(e.entry, (err, stream) => {
        if (err || !stream) return reject(err ?? new Error(`Cannot read ${vpath}`));
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('error', reject);
      });
    });
  }

  readPrefix(vpath: string, bytes: number): Promise<Buffer> {
    const e = this.entries.get(vkey(vpath));
    if (!e) return Promise.reject(new Error(`Not found in ${this.label}: ${vpath}`));
    return new Promise((resolve, reject) => {
      this.zip.openReadStream(e.entry, (err, stream) => {
        if (err || !stream) return reject(err ?? new Error(`Cannot read ${vpath}`));
        const chunks: Buffer[] = [];
        let total = 0;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve(Buffer.concat(chunks).subarray(0, bytes));
        };
        stream.on('data', (c: Buffer) => {
          chunks.push(c);
          total += c.length;
          if (total >= bytes) {
            finish();
            stream.destroy();
          }
        });
        stream.on('end', finish);
        stream.on('close', finish);
        stream.on('error', (e2) => (done ? undefined : reject(e2)));
      });
    });
  }

  async fingerprint(vpath: string): Promise<string> {
    const e = this.entries.get(vkey(vpath));
    if (!e) throw new Error(`Not found in ${this.label}: ${vpath}`);
    return `z${e.entry.crc32.toString(16)}-${e.entry.uncompressedSize}`;
  }

  dispose(): void {
    this.entries.clear();
    this.zip.close();
  }
}
