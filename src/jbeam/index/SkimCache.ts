import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SkimResult } from '../parse/skim';

/** Bump when SkimResult's shape or the skim rules change; old caches are then discarded. */
export const SKIM_CACHE_VERSION = 1;

/** Cache of skim results keyed by file identity + content fingerprint. */
export interface SkimCache {
  get(key: string): SkimResult | undefined;
  set(key: string, value: SkimResult): void;
  save(): Promise<void>;
}

export class MemorySkimCache implements SkimCache {
  readonly map = new Map<string, SkimResult>();
  get(key: string) {
    return this.map.get(key);
  }
  set(key: string, value: SkimResult) {
    this.map.set(key, value);
  }
  async save() {}
}

interface CacheFile {
  version: number;
  entries: Record<string, SkimResult>;
}

/** One JSON file on disk (in the extension's global storage). Loaded once, written on save() if changed. */
export class JsonFileSkimCache implements SkimCache {
  private dirty = false;

  private constructor(
    private readonly file: string,
    private readonly entries: Map<string, SkimResult>,
  ) {}

  static async load(file: string): Promise<JsonFileSkimCache> {
    let entries = new Map<string, SkimResult>();
    try {
      const data = JSON.parse(await fs.promises.readFile(file, 'utf8')) as CacheFile;
      if (data.version === SKIM_CACHE_VERSION) entries = new Map(Object.entries(data.entries));
    } catch {
      // missing or corrupt: start empty
    }
    return new JsonFileSkimCache(file, entries);
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string) {
    return this.entries.get(key);
  }

  set(key: string, value: SkimResult) {
    this.entries.set(key, value);
    this.dirty = true;
  }

  async save(): Promise<void> {
    if (!this.dirty) return;
    const data: CacheFile = { version: SKIM_CACHE_VERSION, entries: Object.fromEntries(this.entries) };
    await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(data));
    await fs.promises.rename(tmp, this.file);
    this.dirty = false;
  }
}
