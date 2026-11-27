/**
 * Skins (port of lua/common/jbeam/sections/licenseplatesSkins.lua + the engine's material lookup).
 *
 * A part is a skin when its slotType contains "skin_" or equals "paint_design". It calls
 * setSkin(slot .. "." .. (skinName or globalSkin)) where slot = skinType, else the part's slotType,
 * and '' for paint_design. The engine then uses, for each mesh material M, the material
 * "M.<slot>.<name>" if one exists, with '' meaning "skin":
 *   paint_design + globalSkin "politi_patrol"  ->  etk800.skin.politi_patrol
 *   skin_gauges + skinName "metric"            ->  etk800_gauges.skin_gauges.metric
 *
 * Skin materials can live in any *materials.json under the vehicle dir or common (modders put
 * them in e.g. politi/skin/skin.materials.json); MaterialIndex already scans all of them.
 */
import type { JDict } from '../util/jtable';

export interface Skin {
  /** "skin" for global skins (paint_design), else the skin slot type, e.g. "skin_gauges". */
  slot: string;
  name: string;
  partName: string;
}

function slotTypesOf(part: JDict): string[] {
  const st = part.slotType;
  if (typeof st === 'string') return [st];
  if (Array.isArray(st)) return st.filter((s): s is string => typeof s === 'string');
  return [];
}

/** Skins set by the active parts. A paint_design skin wins over other global skins (e.g. the main part's "dynamicTextures"). */
export function collectSkins(parts: readonly JDict[]): Skin[] {
  const bySlot = new Map<string, Skin & { rank: number }>();
  for (const part of parts) {
    const types = slotTypesOf(part);
    const isSkin = types.some((t) => t.includes('skin_') || t === 'paint_design');
    const hasGlobal = typeof part.globalSkin === 'string' && part.globalSkin !== '';
    if (!isSkin && !hasGlobal) continue;
    const name = typeof part.skinName === 'string' && part.skinName !== '' ? part.skinName : typeof part.globalSkin === 'string' ? part.globalSkin : '';
    if (!name) continue;
    let slot = typeof part.skinType === 'string' && part.skinType !== '' ? part.skinType : (types.find((t) => t.includes('skin_')) ?? '');
    if (slot === 'paint_design' || !isSkin) slot = '';
    const skin = { slot: slot || 'skin', name, partName: String(part.partName ?? ''), rank: types.includes('paint_design') ? 2 : isSkin ? 1 : 0 };
    const prev = bySlot.get(skin.slot);
    if (!prev || skin.rank >= prev.rank) bySlot.set(skin.slot, skin);
  }
  return [...bySlot.values()].map(({ rank: _rank, ...s }) => s);
}

/** Candidate skinned material names for a mesh material, most specific first. */
export function skinCandidates(material: string, skins: readonly Skin[]): string[] {
  return skins.map((s) => `${material}.${s.slot}.${s.name}`);
}
