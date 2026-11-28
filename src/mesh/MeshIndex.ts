/**
 * Mesh object name -> shape file, per namespace (vehicle dir, then common), like the game's
 * resource search path. A flexbody's `mesh` is an OBJECT name inside some shape file, not a file name.
 *
 * Shape files:
 * - `.cdae` (MessagePack). Preferred: vanilla ships one next to every `.dae`. The header lists
 *   `objectNames`, so indexing never decodes geometry.
 * - `.dae` with no `.cdae` beside it (typical for mods). The game compiles these to
 *   `<userFolder>/temp/<same path>.cdae`, and we use that cache when it is not older than the .dae.
 *   A real DAE fallback comes in M5.
 */
import { pmap } from '../util/pmap';
import { namespaceOf } from '../jbeam/index/PartIndex';
import { MemoryCache, type KeyedCache } from '../jbeam/index/SkimCache';
import { LooseDirSource } from '../vfs/LooseDirSource';
import type { IFileSource } from '../vfs/types';
import type { VirtualFS } from '../vfs/VirtualFS';
import { vkey } from '../vfs/vpath';
import { readCdaeHeader } from './cdae';
import { daeObjectNames, parseDae } from './dae';

export interface ShapeFileRef {
  /** VPath of the shape file actually read. */
  vpath: string;
  source: IFileSource;
  format: 'cdae' | 'dae';
  /** The .dae this came from, when the .cdae is the game's compiled cache. */
  daeVpath?: string;
  /** For a .dae: the game's compiled cache to use if the .dae can't be read. */
  fallback?: ShapeFileRef;
}

export interface MeshIndexDiagnostic {
  severity: 'error' | 'warning' | 'info';
  message: string;
  vpath: string;
}

export interface MeshNamespace {
  namespace: string;
  /** object name -> file (first file in path order wins within a namespace) */
  objects: Map<string, ShapeFileRef>;
  files: number;
  diagnostics: MeshIndexDiagnostic[];
  millis: number;
}

export const MESH_CACHE_VERSION = 1;

async function readHeaderNames(source: IFileSource, vpath: string): Promise<string[]> {
  let buf = await source.readPrefix(vpath, 65536);
  let h = readCdaeHeader(buf);
  if (!h) {
    const headerSize = buf.readUInt32LE(4);
    buf = await source.readPrefix(vpath, 8 + headerSize);
    h = readCdaeHeader(buf);
  }
  if (!h) throw new Error('truncated header');
  return h.objectNames;
}

export class MeshIndex {
  private readonly namespaces = new Map<string, Promise<MeshNamespace>>();

  constructor(
    private readonly vfs: VirtualFS,
    /** `<userFolder>/temp` (the game's compiled-shape cache), if present. */
    private readonly shapeCache?: LooseDirSource,
    private readonly cache: KeyedCache<string[]> = new MemoryCache(),
  ) {}

  namespace(nameOrPath: string): Promise<MeshNamespace> {
    const ns = namespaceOf(nameOrPath);
    let p = this.namespaces.get(ns);
    if (!p) {
      p = this.build(ns);
      this.namespaces.set(ns, p);
      p.catch(() => this.namespaces.delete(ns));
    }
    return p;
  }

  forVehicle(model: string): Promise<MeshNamespace[]> {
    return Promise.all([this.namespace(model), this.namespace('common')]);
  }

  static find(name: string, order: readonly MeshNamespace[]): ShapeFileRef | undefined {
    for (const ns of order) {
      const r = ns.objects.get(name);
      if (r) return r;
    }
    return undefined;
  }

  invalidate(vpath?: string): void {
    if (!vpath) this.namespaces.clear();
    else this.namespaces.delete(namespaceOf(vpath));
  }

  saveCache(): Promise<void> {
    return this.cache.save();
  }

  private async build(ns: string): Promise<MeshNamespace> {
    const t0 = Date.now();
    const out: MeshNamespace = { namespace: ns, objects: new Map(), files: 0, diagnostics: [], millis: 0 };
    const all = this.vfs.list(ns);
    const cdaes = new Set(all.filter((f) => /\.cdae$/i.test(f.vpath)).map((f) => vkey(f.vpath)));
    const refs: ShapeFileRef[] = [];
    for (const f of all) {
      if (/\.cdae$/i.test(f.vpath)) refs.push({ vpath: f.vpath, source: f.source, format: 'cdae' });
      else if (/\.dae$/i.test(f.vpath)) {
        const cdaePath = f.vpath.replace(/\.dae$/i, '.cdae');
        if (cdaes.has(vkey(cdaePath))) continue; // vanilla ships both; the cdae is faster
        // mod meshes: read the .dae directly (always current); the game's compiled cache is the fallback
        const cached = this.shapeCache?.has(cdaePath) ? this.shapeCache : undefined;
        refs.push({ vpath: f.vpath, source: f.source, format: 'dae', fallback: cached ? { vpath: cdaePath, source: cached, format: 'cdae', daeVpath: f.vpath } : undefined });
      }
    }
    refs.sort((a, b) => a.vpath.localeCompare(b.vpath));
    out.files = refs.length;

    const names = await pmap(refs, 16, async (ref, i) => {
      try {
        return await this.objectNames(ref);
      } catch (e) {
        if (ref.fallback) {
          out.diagnostics.push({
            severity: 'warning',
            message: `Could not read ${ref.vpath} (${String(e)}); using the game's compiled cache, which may be out of date.`,
            vpath: ref.vpath,
          });
          refs[i] = ref.fallback;
          try {
            return await this.objectNames(ref.fallback);
          } catch {
            /* fall through */
          }
        }
        out.diagnostics.push({ severity: 'error', message: `Could not read ${ref.vpath}: ${String(e)}`, vpath: ref.vpath });
        return [];
      }
    });
    refs.forEach((ref, i) => {
      for (const name of names[i]!) {
        if (!out.objects.has(name)) out.objects.set(name, ref);
      }
    });
    out.millis = Date.now() - t0;
    return out;
  }

  /** Object names of a shape file, cached by content fingerprint. */
  private async objectNames(ref: ShapeFileRef): Promise<string[]> {
    const key = `${vkey(ref.vpath)}|${ref.source.id}|${await ref.source.fingerprint(ref.vpath)}`;
    let n = this.cache.get(key);
    if (!n) {
      n = ref.format === 'dae' ? daeObjectNames(parseDae((await ref.source.read(ref.vpath)).toString('utf8'))) : await readHeaderNames(ref.source, ref.vpath);
      this.cache.set(key, n);
    }
    return n;
  }}
