/**
 * Port of lua/common/jbeam/slotSystem.lua `findParts` / `fillSlots_rec` / `partFitsSlot`.
 *
 * Walks the slot tree forward from the main part. Each slot takes the part the config names, or
 * else the slot's default. Produces:
 *  - the slot tree (for the UI),
 *  - the unify journal in POST-order (children before parents). Merging in that order folds
 *    everything into the root.
 *  - slotOptions per part (nodeOffset, nodeMove, … accumulated down the tree).
 */
import type { PartsTreeNode, VehicleConfig } from '../../config/PcFile';
import type { Diagnostics } from '../Diagnostics';
import { deepcopy, getSrc, tableMerge, type JDict, type SrcRef } from '../util/jtable';
import type { Part, PartStore, SlotDef } from './PartStore';

export type DecisionMethod = 'main' | 'user' | 'user-empty' | 'default' | 'default-empty' | 'missing';

export interface SlotTreeNode {
  /** Slot id (slot name), or the main part's slotType for the root. */
  id: string;
  /** "/slotA/slotB/" */
  path: string;
  chosenPartName: string;
  /** "/slotA/slotB/partName" ("" when empty) */
  partPath: string;
  decisionMethod: DecisionMethod;
  description?: string;
  allowTypes?: string[];
  /** Where the slot is declared (in the parent part). */
  slotSrc?: SrcRef;
  /** Where the chosen part is defined. */
  partSrc?: SrcRef;
  children: SlotTreeNode[];
}

export interface JournalEntry {
  parent: Part;
  part: Part;
  level: number;
  slotOptions: JDict;
  partPath: string;
  slot: SlotDef;
}

export interface FoundParts {
  root: Part;
  tree: SlotTreeNode;
  /** Post-order (children first). */
  journal: JournalEntry[];
  /** Same entries in pre-order (parents first); used for components. */
  journalC: JournalEntry[];
  /** slot path -> part name ('' = empty) */
  slotPartMap: Map<string, string>;
  /** part path -> part name */
  activeParts: Map<string, string>;
}

const STRIP_FROM_OPTIONS = ['name', 'type', 'allowTypes', 'denyTypes', 'default', 'description', 'maxRecursion'];

/** partFitsSlot for slots2 (v1 slots are converted to allowTypes on load). */
export function partFitsSlot(part: { slotType: unknown }, slot: SlotDef): { fits: boolean; reason?: string } {
  const allow = slot.allowTypes ?? [];
  const deny = slot.denyTypes ?? [];
  if (typeof part.slotType === 'string') {
    const fits = allow.includes(part.slotType);
    return fits ? { fits } : { fits, reason: 'Part type not in allowed types' };
  }
  if (Array.isArray(part.slotType)) {
    const types = part.slotType as string[];
    if (!types.some((t) => allow.includes(t))) return { fits: false, reason: 'No matching allowed types found' };
    if (types.some((t) => deny.includes(t))) return { fits: false, reason: 'Part type is in deny list' };
    return { fits: true };
  }
  return { fits: false, reason: 'Invalid slot configuration' };
}

export class SlotResolver {
  constructor(
    private readonly store: PartStore,
    private readonly diag: Diagnostics,
  ) {}

  async findParts(config: VehicleConfig, mainPartName: string): Promise<FoundParts | undefined> {
    const root = await this.store.get(mainPartName);
    if (!root) {
      this.diag.error(`Main part "${mainPartName}" not found, unable to spawn`);
      return undefined;
    }
    const mainPartPath = '/' + mainPartName;
    const tree: SlotTreeNode = {
      id: Array.isArray(root.slotType) ? root.slotType.join(',') : String(root.slotType),
      path: '/',
      chosenPartName: mainPartName,
      partPath: mainPartPath,
      decisionMethod: 'main',
      partSrc: this.store.srcOf(mainPartName),
      children: [],
    };
    const out: FoundParts = {
      root,
      tree,
      journal: [],
      journalC: [],
      slotPartMap: new Map(),
      activeParts: new Map([[mainPartPath, mainPartName]]),
    };
    if (root.slots2) {
      await this.fill(config, undefined, root, 1, undefined, tree.children, '/', out, new Map());
    }
    return out;
  }

  private async fill(
    config: VehicleConfig,
    userNode: PartsTreeNode | undefined,
    current: Part,
    level: number,
    parentOptions: JDict | undefined,
    children: SlotTreeNode[],
    path: string,
    out: FoundParts,
    slotRecursion: Map<string, number>,
  ): Promise<void> {
    if (level > 50) {
      this.diag.error('More than 50 slot recursion levels; check for cycles');
      return;
    }
    for (const slotDef of current.slots2 ?? []) {
      const slotOptions: JDict = tableMerge(deepcopy(parentOptions) ?? {}, deepcopy(slotDef));
      const slotId = String(slotDef.name);
      const recursionLevel = (slotRecursion.get(slotId) ?? 0) + 1;
      if (typeof slotDef.maxRecursion === 'number' && recursionLevel > slotDef.maxRecursion) continue;
      const newPath = path + slotId + '/';
      for (const k of STRIP_FROM_OPTIONS) delete slotOptions[k];

      const entry: SlotTreeNode = {
        id: slotId,
        path: newPath,
        chosenPartName: '',
        partPath: '',
        decisionMethod: 'missing',
        description: slotDef.description,
        allowTypes: slotDef.allowTypes,
        slotSrc: getSrc(slotDef),
        children: [],
      };

      // what does the config want?
      let userPartName: string | undefined;
      if (config.parts) {
        const desired = config.parts[slotId];
        userPartName = desired === 'none' ? '' : desired;
        if (userPartName === undefined) userPartName = config.parts[newPath];
      } else if (config.partsTree) {
        const child = (userNode ?? config.partsTree).children?.[slotId];
        if (child) userPartName = child.chosenPartName === 'none' ? '' : child.chosenPartName;
      }

      if (userPartName === '') {
        entry.decisionMethod = 'user-empty';
        children.push(entry);
        out.slotPartMap.set(newPath, '');
        continue;
      }

      let chosen: Part | undefined;
      let chosenName: string | undefined;
      if (userPartName) {
        chosen = await this.store.get(userPartName);
        if (chosen) {
          chosenName = chosen.partName;
          const fit = partFitsSlot(chosen, slotDef);
          if (!fit.fits) {
            this.diag.error(
              `Part "${userPartName}" does not fit slot "${slotId}" (${fit.reason}; allowed: ${slotDef.allowTypes.join(', ')}). Using the default.`,
              getSrc(slotDef),
            );
            chosen = undefined;
            chosenName = undefined;
          }
          entry.decisionMethod = 'user';
        } else {
          this.diag.error(
            `Slot "${slotId}": part "${userPartName}" from the config was not found; using default "${slotDef.default ?? ''}"`,
            getSrc(slotDef),
          );
        }
      }

      if (slotDef.default !== undefined && slotDef.default !== null && !chosen) {
        if (slotDef.default === '') {
          entry.decisionMethod = 'default-empty';
          children.push(entry);
          out.slotPartMap.set(newPath, '');
          continue;
        }
        chosenName = String(slotDef.default);
        entry.decisionMethod = 'default';
        chosen = await this.store.get(chosenName);
        if (!chosen) this.diag.error(`Slot "${slotId}": default part "${chosenName}" not found`, getSrc(slotDef));
      }

      children.push(entry);

      if (chosen && chosenName) {
        const partPath = newPath + chosenName;
        delete slotOptions.coreSlot;
        delete slotOptions.variables;
        entry.partPath = partPath;
        entry.chosenPartName = chosenName;
        entry.partSrc = this.store.srcOf(chosenName);
        out.slotPartMap.set(newPath, chosenName);
        out.activeParts.set(partPath, chosenName);

        const nextUserNode = config.partsTree ? (userNode ?? config.partsTree).children?.[slotId] : undefined;
        const uj: JournalEntry = { parent: current, part: chosen, level, slotOptions, partPath, slot: slotDef };
        out.journalC.push(uj); // pre-order

        if (chosen.slots2) {
          const prev = slotRecursion.get(slotId);
          slotRecursion.set(slotId, recursionLevel);
          await this.fill(config, nextUserNode, chosen, level + 1, slotOptions, entry.children, newPath, out, slotRecursion);
          if (prev === undefined) slotRecursion.delete(slotId);
          else slotRecursion.set(slotId, prev);
        }
        out.journal.push(uj); // post-order
      } else {
        entry.decisionMethod = entry.decisionMethod === 'default' || entry.decisionMethod === 'user' ? 'missing' : entry.decisionMethod;
        out.slotPartMap.set(newPath, '');
      }
    }
  }
}
