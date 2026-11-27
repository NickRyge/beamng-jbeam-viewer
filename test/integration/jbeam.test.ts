// Parse and index real game + mod jbeam. Skipped unless BEAMNG_GAME_PATH is set (see docs/getting-started.md).
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PartIndex, type NamespaceIndex } from '../../src/jbeam/index/PartIndex';
import { MemorySkimCache } from '../../src/jbeam/index/SkimCache';
import { parseSjson, parseSjsonAt } from '../../src/jbeam/parse/sjson';
import { mountSources } from '../../src/vfs/mountSources';

const GAME = process.env.BEAMNG_GAME_PATH;
const MOD = process.env.BEAMNG_MOD_PATH;

function summary(ns: NamespaceIndex): string {
  const errs = ns.diagnostics.filter((d) => d.severity === 'error').length;
  return `${ns.namespace}: ${ns.fileCount} files, ${ns.parts.size} parts, ${ns.rejected.size} rejected, ${errs} errors, ${ns.diagnostics.length - errs} warnings, ${ns.millis} ms (cache hits ${ns.cacheHits})`;
}

describe.skipIf(!GAME)('real jbeam', () => {
  it('indexes etk800 + common (cold, then warm from cache)', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: MOD ? [MOD] : [] });
    try {
      const cache = new MemorySkimCache();
      const cold = await new PartIndex(r.vfs, cache).forVehicle('etk800');
      const warm = await new PartIndex(r.vfs, cache).forVehicle('etk800');
      for (const ns of cold) console.log('cold ' + summary(ns));
      for (const ns of warm) console.log('warm ' + summary(ns));
      for (const ns of cold) {
        for (const d of ns.diagnostics.filter((x) => x.severity === 'error').slice(0, 10)) {
          console.log(`  ERROR ${d.vpath}:${d.line + 1}:${d.col + 1} [${d.source.label}] ${d.message}`);
        }
      }
      const [etk, common] = cold;
      expect(etk!.parts.size).toBeGreaterThan(100);
      expect(common!.parts.size).toBeGreaterThan(500);
      expect(PartIndex.getPart('etk800', cold)?.slotTypes).toEqual(['main']);
      expect(warm[1]!.cacheHits).toBe(common!.fileCount);
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);

  it('full parse of every jbeam agrees with the skim spans', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: MOD ? [MOD] : [] });
    try {
      const idx = new PartIndex(r.vfs);
      const namespaces = await idx.forVehicle('etk800');
      let parts = 0;
      let mismatches = 0;
      let failedFiles = 0;
      const t0 = Date.now();
      for (const ns of namespaces) {
        const byFile = new Map<string, typeof ns.parts extends Map<string, infer R> ? R[] : never>();
        for (const p of ns.parts.values()) byFile.set(p.vpath, [...(byFile.get(p.vpath) ?? []), p]);
        for (const [vpath, refs] of byFile) {
          const text = (await refs[0]!.source.read(vpath)).toString('utf8');
          const full = parseSjson(text, { spans: false });
          if (full.failed) failedFiles++;
          const root = full.value as Record<string, unknown>;
          for (const ref of refs) {
            parts++;
            const one = parseSjsonAt(text, ref.start, { spans: false });
            if (JSON.stringify(one.value) !== JSON.stringify(root[ref.name])) mismatches++;
          }
        }
      }
      console.log(`full-parsed ${parts} parts in ${Date.now() - t0} ms; ${mismatches} span mismatches, ${failedFiles} failed files`);
      expect(mismatches).toBe(0);
      expect(failedFiles).toBe(0);
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);

  it('parses every .pc and materials.json in etk800 + common', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: MOD ? [MOD] : [] });
    try {
      const files = [...r.vfs.list('/vehicles/etk800/'), ...r.vfs.list('/vehicles/common/')].filter((f) =>
        /\.pc$|materials\.json$/i.test(f.vpath),
      );
      const bad: string[] = [];
      for (const f of files) {
        const res = parseSjson((await f.source.read(f.vpath)).toString('utf8'), { spans: false });
        if (res.failed) bad.push(`${f.vpath} [${f.source.label}]: ${res.issues[0]!.message}`);
      }
      console.log(`parsed ${files.length} .pc/materials files, ${bad.length} failed`);
      for (const b of bad) console.log('  ' + b);
      expect(bad).toEqual([]);
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);
});

describe.skipIf(!GAME || !MOD)('mod jbeam', () => {
  it('indexes every vehicle the mod touches', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [MOD!] });
    try {
      const idx = new PartIndex(r.vfs);
      const label = path.basename(MOD!);
      for (const model of ['etk800', 'lansdale', 'roamer', 'sunburst2', 'van', 'vivace', 'common']) {
        const ns = await idx.namespace(model);
        const modParts = [...ns.parts.values()].filter((p) => p.source.label === label).length;
        console.log(`${summary(ns)}; ${modParts} parts from mod`);
        for (const d of ns.diagnostics.filter((x) => x.source.label === label)) {
          console.log(`  ${d.severity.toUpperCase()} ${d.vpath}:${d.line + 1}:${d.col + 1} ${d.message}`);
        }
      }
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);
});
