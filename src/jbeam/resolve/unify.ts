/**
 * Port of slotSystem.unifyParts / unifyPartJournal: fold each child part into its parent
 * (post-order), so the root ends up holding every section of the vehicle.
 *
 * List (table) sections:
 * - The child's rows are appended after the parent's rows.
 * - The child's header row is replaced by a modifier dict holding the slotOptions plus
 *   partOrigin/partPath. That is how nodeOffset/nodeMove reach rows, and how every row knows
 *   which part it came from.
 * - A dict that resets those keys to "" goes after the child's rows.
 *
 * Dict sections merge key by key. "$+k"/"$*k"/"$<k"/"$>k" mean sum, multiply, min and max.
 * Scalars overwrite (except slotType/partName).
 */
import type { Diagnostics } from '../Diagnostics';
import { deepcopy, getSrc, isDict, isPlainObject, type JDict } from '../util/jtable';
import type { JournalEntry } from './SlotResolver';

const SKIP = new Set(['slots', 'slots2', 'information']);

function slotOptionsRow(slotOptions: JDict, partOrigin: string, partPath: string): { set: JDict; reset: JDict } {
  const set: JDict = { ...deepcopy(slotOptions), partOrigin, partPath };
  const reset: JDict = {};
  for (const k of Object.keys(set)) reset[k] = '';
  return { set, reset };
}

export function unifyParts(target: JDict, sourceRaw: JDict, slotOptions: JDict, partPath: string, diag?: Diagnostics): void {
  const source = deepcopy(sourceRaw);
  const partOrigin = String(source.partName);
  for (const sectionKey of Object.keys(source)) {
    if (SKIP.has(sectionKey)) continue;
    const section = source[sectionKey];
    const existing = target[sectionKey];

    if (existing === undefined) {
      target[sectionKey] = section;
      if (Array.isArray(section) && !isDict(section)) {
        const { set, reset } = slotOptionsRow(slotOptions, partOrigin, partPath);
        section.splice(1, 0, set);
        section.push(reset);
      }
      continue;
    }

    if (typeof existing === 'object' && existing !== null && typeof section === 'object' && section !== null) {
      if (Array.isArray(section) && Array.isArray(existing)) {
        let first = true;
        let opts: { set: JDict; reset: JDict } | undefined;
        for (const row of section) {
          if (row === undefined) continue; // nil holes are skipped by pairs()
          if (first) {
            // the child's header row is replaced by its slot options
            opts = slotOptionsRow(slotOptions, partOrigin, partPath);
            existing.push(opts.set);
            first = false;
          } else existing.push(row);
        }
        if (opts) existing.push(opts.reset);
      } else if (isPlainObject(section) && isPlainObject(existing)) {
        for (const k of Object.keys(section)) {
          const v = section[k];
          if (typeof v === 'number' && k.charCodeAt(0) === 36) {
            let actual = k.slice(2);
            let existingValue = existing[actual];
            const existingModifier = existing[k];
            if (typeof existingModifier === 'number') {
              existingValue = existingModifier;
              actual = k;
            }
            if (typeof existingValue === 'number') {
              const op = k.charCodeAt(1);
              if (op === 43) existing[actual] = existingValue + v;
              else if (op === 42) existing[actual] = existingValue * v;
              else if (op === 60) existing[actual] = Math.min(existingValue, v);
              else if (op === 62) existing[actual] = Math.max(existingValue, v);
              else existing[k] = v;
            } else existing[k] = v;
          } else existing[k] = v;
        }
      } else {
        diag?.warn(`Section "${sectionKey}" of part "${partOrigin}" mixes a list and a dict with its parent; skipped`, getSrc(section));
      }
      continue;
    }

    if (sectionKey !== 'slotType' && sectionKey !== 'partName') target[sectionKey] = section;
  }
}

/** Merge the whole journal into the root (journal is post-order). */
export function unifyJournal(journal: JournalEntry[], diag?: Diagnostics): void {
  for (const j of journal) unifyParts(j.parent, j.part, j.slotOptions, j.partPath, diag);
}
