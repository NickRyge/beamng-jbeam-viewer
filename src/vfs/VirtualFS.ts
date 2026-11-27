import type { IFileSource } from './types';
import { vkey } from './vpath';

export interface ResolvedFile {
  vpath: string;
  source: IFileSource;
}

/**
 * Layered virtual filesystem, like the game's: the highest-priority source that
 * has a path wins (workspace mod > extra mods > game).
 */
export class VirtualFS {
  private sources: IFileSource[] = [];

  constructor(sources: IFileSource[] = []) {
    for (const s of sources) this.add(s);
  }

  add(source: IFileSource): void {
    this.sources.push(source);
    // stable sort: highest priority first
    this.sources.sort((a, b) => b.priority - a.priority);
  }

  /** Sources, highest priority first. */
  getSources(): readonly IFileSource[] {
    return this.sources;
  }

  /** Top-most source holding `vpath`, or undefined. */
  resolve(vpath: string): ResolvedFile | undefined {
    for (const source of this.sources) {
      if (source.has(vpath)) return { vpath, source };
    }
    return undefined;
  }

  /** All sources holding `vpath` (top-most first). Useful to show what a mod overrides. */
  resolveAll(vpath: string): ResolvedFile[] {
    return this.sources.filter((s) => s.has(vpath)).map((source) => ({ vpath, source }));
  }

  async read(vpath: string): Promise<Buffer> {
    const r = this.resolve(vpath);
    if (!r) throw new Error(`File not found in any source: ${vpath}`);
    return r.source.read(vpath);
  }

  /** Every visible file under `prefix`, deduplicated by case-insensitive path (top-most source wins). */
  list(prefix: string): ResolvedFile[] {
    const prefixKey = vkey(prefix);
    const seen = new Map<string, ResolvedFile>();
    for (const source of this.sources) {
      for (const vpath of source.list(prefixKey)) {
        const k = vkey(vpath);
        if (!seen.has(k)) seen.set(k, { vpath, source });
      }
    }
    return [...seen.values()];
  }

  dispose(): void {
    for (const s of this.sources) s.dispose();
    this.sources = [];
  }
}
