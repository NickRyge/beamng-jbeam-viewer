/**
 * The loader pipeline, in the same order as lua/common/jbeam/loader.lua `loadJbeam`:
 *   index (vehicle dir, common) -> findParts (slot tree) -> variables -> unify -> tableSchema -> nodes/beams
 */
import type { VehicleConfig } from '../config/PcFile';
import { assemble, type AssembledVehicle } from './assemble/assemble';
import { collectSkins, type Skin } from './assemble/skins';
import { Diagnostics } from './Diagnostics';
import type { NamespaceIndex, PartIndex } from './index/PartIndex';
import { PartStore } from './resolve/PartStore';
import { SlotResolver, type SlotTreeNode } from './resolve/SlotResolver';
import { unifyJournal } from './resolve/unify';
import { processVariables, type VariableRecord } from './resolve/variables';

export interface LoadedVehicle {
  model: string;
  mainPartName?: string;
  tree?: SlotTreeNode;
  assembled?: AssembledVehicle;
  variables: Record<string, VariableRecord>;
  /** Active skins (paint_design / skin_* parts). */
  skins: Skin[];
  namespaces: NamespaceIndex[];
  diagnostics: Diagnostics;
  timings: Record<string, number>;
}

/** io.getMainPartName: the first part with slotType "main", vehicle dir before common. */
export function findMainPartName(namespaces: readonly NamespaceIndex[]): string | undefined {
  for (const ns of namespaces) {
    const mains = ns.bySlotType.get('main');
    if (mains?.length) return mains[0];
  }
  return undefined;
}

export async function loadVehicle(index: PartIndex, model: string, config: VehicleConfig): Promise<LoadedVehicle> {
  const diag = new Diagnostics();
  const timings: Record<string, number> = {};
  let t = Date.now();
  const lap = (name: string) => {
    const now = Date.now();
    timings[name] = now - t;
    t = now;
  };

  const namespaces = await index.forVehicle(model);
  lap('index');
  const out: LoadedVehicle = { model, variables: {}, skins: [], namespaces, diagnostics: diag, timings };

  const mainPartName = config.mainPartName ?? findMainPartName(namespaces);
  out.mainPartName = mainPartName;
  if (!mainPartName) {
    diag.error(`No part with slotType "main" found for ${model}`);
    return out;
  }

  const store = new PartStore(namespaces, diag);
  const found = await new SlotResolver(store, diag).findParts(config, mainPartName);
  lap('slots');
  if (!found) return out;
  out.tree = found.tree;

  out.variables = processVariables(found.root, found.journal, found.journalC, config.vars ?? {}, diag).all;
  lap('variables');

  // skins come from individual parts (unify would let scalar fields like globalSkin overwrite each other)
  out.skins = collectSkins([found.root, ...found.journal.map((j) => j.part)]);

  found.root.partOrigin = found.root.partName;
  found.root.partPath = '/' + found.root.partName;
  unifyJournal(found.journal, diag);
  lap('unify');

  out.assembled = assemble(found.root, diag);
  lap('assemble');
  return out;
}
