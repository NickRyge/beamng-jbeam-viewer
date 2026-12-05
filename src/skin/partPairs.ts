// Skin editor mirror, step M4 (docs/texture-editor-spec.md item 6): the part pairs table. Without setup a part
// mirrors onto its partner by name (mirror.ts partnerNames), else onto whatever skin is nearest across the middle
// (by shape). The user fixes exceptions here; the fixes are kept per vehicle by VS Code, like material presets.
// Pure, no three.js.
import { partnerNames } from './mirror';

/** Mirror onto any part (nearest skin across the middle), ignoring what the name says. */
export const ANY_PART = '*';

/** One vehicle's fixes: part (mesh) -> the part it mirrors onto (itself for a centre part), or ANY_PART. */
export type PartPairs = Record<string, string>;
/** Every vehicle's fixes, by vehicle model. */
export type AllPartPairs = Record<string, PartPairs>;

/** Stored value -> checked pairs (anything odd is dropped). */
export function parsePartPairs(raw: unknown): AllPartPairs {
  const out: AllPartPairs = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [model, pairs] of Object.entries(raw as Record<string, unknown>)) {
    if (!model || !pairs || typeof pairs !== 'object' || Array.isArray(pairs)) continue;
    const p: PartPairs = {};
    for (const [a, b] of Object.entries(pairs as Record<string, unknown>)) if (a && typeof b === 'string' && b) p[a] = b;
    if (Object.keys(p).length) out[model] = p;
  }
  return out;
}

/**
 * Set what `part` mirrors onto: a part (the pair goes both ways, and their old partners are let go), itself,
 * ANY_PART, or undefined to go back to automatic. Returns new pairs.
 */
export function setPair(pairs: PartPairs, part: string, onto: string | undefined): PartPairs {
  const out = { ...pairs };
  const letGo = (x: string) => {
    const old = out[x];
    if (old !== undefined && old !== x && old !== ANY_PART && out[old] === x) delete out[old];
    delete out[x];
  };
  letGo(part);
  if (onto === undefined) return out;
  if (onto !== part && onto !== ANY_PART) {
    letGo(onto);
    out[onto] = part;
  }
  out[part] = onto;
  return out;
}

/** How a part finds its partner: the user's pair, its name, or the nearest skin across the middle. */
export type PairSource = 'yours' | 'name' | 'shape';

/**
 * The partner candidates for the mirror (meshes.ts skinMirrorPieces): the user's pair first, else the name's
 * (only names of parts the car has); empty = any part, by shape.
 */
export function pairPartners(pairs: PartPairs, parts: ReadonlySet<string>): (mesh: string) => string[] {
  return (mesh) => {
    const p = pairs[mesh];
    if (p !== undefined) return p === ANY_PART ? [] : [p];
    return partnerNames(mesh).filter((n) => parts.has(n));
  };
}

/** What the table shows for a part: where its partner comes from and who it is (undefined: any part, by shape). */
export function pairOf(pairs: PartPairs, parts: ReadonlySet<string>, mesh: string): { source: PairSource; partner?: string } {
  const p = pairs[mesh];
  if (p !== undefined) return { source: 'yours', partner: p === ANY_PART ? undefined : p };
  const named = partnerNames(mesh).find((n) => parts.has(n));
  return named ? { source: 'name', partner: named } : { source: 'shape' };
}
