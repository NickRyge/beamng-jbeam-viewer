import { skimJbeam, type SkimResult } from '../parse/skim';
import type { IFileSource } from '../../vfs/types';
import type { VirtualFS } from '../../vfs/VirtualFS';
import { vkey } from '../../vfs/vpath';
import { pmap } from '../../util/pmap';
import { MemorySkimCache, type SkimCache } from './SkimCache';

/** Where a part lives. Resolution parses only [start, end) of the file. */
export interface PartRef {
  name: string;
  namespace: string;
  vpath: string;
  source: IFileSource;
  start: number;
  end: number;
  slotTypes: string[];
  line: number;
  col: number;
  title?: string;
  authors?: string;
  isAuxiliary?: boolean;
}

export interface IndexDiagnostic {
  vpath: string;
  source: IFileSource;
  severity: 'error' | 'warning';
  message: string;
  offset: number;
  line: number;
  col: number;
}

/** Index of one namespace (/vehicles/<dir>/), like the game's partFileMap/partSlotMap for that dir. */
export interface NamespaceIndex {
  namespace: string;
  /** Parts the game would load: valid slotType, file without syntax errors. */
  parts: Map<string, PartRef>;
  /** slotType -> part names, sorted. */
  bySlotType: Map<string, string[]>;
  /** Parts the game drops because their file has a syntax error (shown, never used). */
  rejected: Map<string, PartRef>;
  fileCount: number;
  diagnostics: IndexDiagnostic[];
  millis: number;
  cacheHits: number;
}

/** Normalise "etk800", "/vehicles/etk800", "/vehicles/etk800/" to "/vehicles/etk800/" (lower-cased key). */
export function namespaceOf(nameOrPath: string): string {
  const k = vkey(nameOrPath.includes('/') ? nameOrPath : `/vehicles/${nameOrPath}`);
  const m = /^\/vehicles\/[^/]+/.exec(k);
  if (!m) throw new Error(`Not a vehicle namespace: ${nameOrPath}`);
  return m[0] + '/';
}

/**
 * Part name -> file index, built per namespace on first use and memoised.
 *
 * The index is a cheap pass over each file (skimJbeam). The resolver then walks the slot tree forward
 * from the root and looks parts up by name. Nothing ever searches backward.
 * The game indexes `{vehicleDir, '/vehicles/common/'}` the same way (lua/common/jbeam/io.lua).
 */
export class PartIndex {
  private readonly namespaces = new Map<string, Promise<NamespaceIndex>>();

  constructor(
    private readonly vfs: VirtualFS,
    private readonly cache: SkimCache = new MemorySkimCache(),
    private readonly concurrency = 16,
  ) {}

  namespace(nameOrPath: string): Promise<NamespaceIndex> {
    const ns = namespaceOf(nameOrPath);
    let p = this.namespaces.get(ns);
    if (!p) {
      p = this.build(ns);
      this.namespaces.set(ns, p);
      // don't memoise failures
      p.catch(() => this.namespaces.delete(ns));
    }
    return p;
  }

  /** Index a vehicle the way the game does: its own dir first, then common. */
  async forVehicle(model: string): Promise<NamespaceIndex[]> {
    return Promise.all([this.namespace(model), this.namespace('common')]);
  }

  /** First hit in namespace order (the vehicle dir wins over common), like io.getPart. */
  static getPart(name: string, order: readonly NamespaceIndex[]): PartRef | undefined {
    for (const ns of order) {
      const p = ns.parts.get(name);
      if (p) return p;
    }
    return undefined;
  }

  /** Drop memoised namespaces (all, or the one containing `vpath`) so they rebuild on next use. */
  invalidate(vpath?: string): void {
    if (!vpath) this.namespaces.clear();
    else this.namespaces.delete(namespaceOf(vpath));
  }

  saveCache(): Promise<void> {
    return this.cache.save();
  }

  private async build(ns: string): Promise<NamespaceIndex> {
    const t0 = Date.now();
    const files = this.vfs
      .list(ns)
      .filter((f) => f.vpath.toLowerCase().endsWith('.jbeam'))
      .sort((a, b) => a.vpath.localeCompare(b.vpath));

    let cacheHits = 0;
    const skims = await pmap(files, this.concurrency, async (f): Promise<SkimResult> => {
      const key = `${vkey(f.vpath)}|${f.source.id}|${await f.source.fingerprint(f.vpath)}`;
      const hit = this.cache.get(key);
      if (hit) {
        cacheHits++;
        return hit;
      }
      const text = (await f.source.read(f.vpath)).toString('utf8');
      const res = skimJbeam(text);
      if (!f.source.volatile) this.cache.set(key, res);
      return res;
    });

    const out: NamespaceIndex = {
      namespace: ns,
      parts: new Map(),
      bySlotType: new Map(),
      rejected: new Map(),
      fileCount: files.length,
      diagnostics: [],
      millis: 0,
      cacheHits,
    };

    files.forEach((f, i) => {
      const skim = skims[i]!;
      for (const issue of skim.issues) out.diagnostics.push({ vpath: f.vpath, source: f.source, ...issue });
      for (const sp of skim.parts) {
        if (!sp.slotTypes) continue; // game ignores parts without slotType (already a diagnostic)
        const ref: PartRef = {
          name: sp.name,
          namespace: ns,
          vpath: f.vpath,
          source: f.source,
          start: sp.start,
          end: sp.end,
          line: sp.line,
          col: sp.col,
          slotTypes: sp.slotTypes,
          title: sp.title,
          authors: sp.authors,
          isAuxiliary: sp.isAuxiliary,
        };
        if (skim.failed) {
          out.rejected.set(sp.name, ref);
          continue;
        }
        const prev = out.parts.get(sp.name);
        if (prev) {
          // The game's winner here is hash-order dependent. We pick the higher-priority source (mod over game).
          const keepNew = ref.source.priority > prev.source.priority;
          const [winner, loser] = keepNew ? [ref, prev] : [prev, ref];
          out.parts.set(sp.name, winner);
          out.diagnostics.push({
            vpath: loser.vpath,
            source: loser.source,
            severity: 'warning',
            message: `Duplicate part "${sp.name}" (also in ${winner.vpath} [${winner.source.label}]). The game's choice is unpredictable; the viewer uses ${winner.vpath}.`,
            offset: loser.start,
            line: loser.line,
            col: loser.col,
          });
          continue;
        }
        out.parts.set(sp.name, ref);
      }
    });

    for (const ref of out.parts.values()) {
      for (const st of ref.slotTypes) {
        const list = out.bySlotType.get(st) ?? [];
        list.push(ref.name);
        out.bySlotType.set(st, list);
      }
    }
    for (const list of out.bySlotType.values()) list.sort();

    out.millis = Date.now() - t0;
    return out;
  }
}
