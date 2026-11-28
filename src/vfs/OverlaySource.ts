import { createHash } from 'node:crypto';
import type { IFileSource, SourceKind } from './types';
import { normalizeVPath, vkey } from './vpath';

/**
 * The text of open, edited documents, layered above everything else so the loader sees what the
 * user typed before it is saved (live structure updates). Each entry remembers the file on disk it
 * shadows, so Problems and click-to-source still point at the real file.
 */
export class OverlaySource implements IFileSource {
  readonly id = 'overlay:open-documents';
  readonly label = 'unsaved editors';
  readonly kind: SourceKind = 'workspace';
  readonly priority = Number.MAX_SAFE_INTEGER;
  readonly volatile = true;
  private readonly files = new Map<string, { vpath: string; data: Buffer; fsPath?: string; hash: string }>();

  get fileCount(): number {
    return this.files.size;
  }

  /** Set a document's text. Returns false when it is unchanged. */
  set(vpath: string, text: string, fsPath?: string): boolean {
    const v = normalizeVPath(vpath);
    const data = Buffer.from(text, 'utf8');
    const hash = createHash('sha1').update(data).digest('hex');
    const k = vkey(v);
    if (this.files.get(k)?.hash === hash) return false;
    this.files.set(k, { vpath: v, data, fsPath, hash });
    return true;
  }

  /** Drop a document (saved or closed): the file below shows through again. Returns whether it was there. */
  delete(vpath: string): boolean {
    return this.files.delete(vkey(vpath));
  }

  list(prefixKey: string): string[] {
    return [...this.files.entries()].filter(([k]) => k.startsWith(prefixKey)).map(([, f]) => f.vpath);
  }

  has(vpath: string): boolean {
    return this.files.has(vkey(vpath));
  }

  async read(vpath: string): Promise<Buffer> {
    const f = this.files.get(vkey(vpath));
    if (!f) throw new Error(`Not in the overlay: ${vpath}`);
    return f.data;
  }

  async readPrefix(vpath: string, bytes: number): Promise<Buffer> {
    return (await this.read(vpath)).subarray(0, bytes);
  }

  async fingerprint(vpath: string): Promise<string> {
    const f = this.files.get(vkey(vpath));
    if (!f) throw new Error(`Not in the overlay: ${vpath}`);
    return `ov:${f.hash}`;
  }

  absPath(vpath: string): string | undefined {
    return this.files.get(vkey(vpath))?.fsPath;
  }

  /** Kept across remounts: the documents are still open. */
  dispose(): void {}
}
