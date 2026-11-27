import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SkimResult } from '../parse/skim';

/** Bump when a cached shape or its producing rules change; old caches are then discarded. */
export const SKIM_CACHE_VERSION = 1;

/** Cache of per-file results keyed by file identity + content fingerprint. */
export interface KeyedCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  save(): Promise<void>;
}

export type SkimCache = KeyedCache<SkimResult>;

export class MemoryCache<T> implements KeyedCache<T> {
  readonly map = new Map<string, T>();
  get(key: string) {
    return this.map.get(key);
  }
  set(key: string, value: T) {
    this.map.set(key, value);
  }
  async save() {}
}

/** @deprecated name kept for existing callers */
export class MemorySkimCache extends MemoryCache<SkimResult> {}

interface CacheFile<T> {
  version: number;
  entries: Record<string, T>;
}

/** One JSON file on disk (in the extension's global storage). Loaded once, written on save() if changed. */
export class JsonFileCache<T> implements KeyedCache<T> {
  private dirty = false;

  private constructor(
    private readonly file: string,
    private readonly version: number,
    private readonly entries: Map<string, T>,
  ) {}

  static async load<T>(file: string, version: number): Promise<JsonFileCache<T>> {
    let entries = new Map<string, T>();
    try {
      const data = JSON.parse(await fs.promises.readFile(file, 'utf8')) as CacheFile<T>;
      if (data.version === version) entries = new Map(Object.entries(data.entries));
    } catch {
      // missing or corrupt: start empty
    }
    return new JsonFileCache<T>(file, version, entries);
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string) {
    return this.entries.get(key);
  }

  set(key: string, value: T) {
    this.entries.set(key, value);
    this.dirty = true;
  }

  async save(): Promise<void> {
    if (!this.dirty) return;
    const data: CacheFile<T> = { version: this.version, entries: Object.fromEntries(this.entries) };
    await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(data));
    await fs.promises.rename(tmp, this.file);
    this.dirty = false;
  }
}

/** Skim cache file helper (kept for existing callers). */
export const JsonFileSkimCache = {
  load: (file: string) => JsonFileCache.load<SkimResult>(file, SKIM_CACHE_VERSION),
};
