import type { VirtualFS } from '../vfs/VirtualFS';
import { vbasename, vextname, vsegments } from '../vfs/vpath';

export interface VehicleEntry {
  /** Folder name under /vehicles/, e.g. "etk800". */
  model: string;
  /** VPaths of the parts configs (.pc) visible for this model. */
  configs: string[];
  jbeamCount: number;
  /** Labels of the sources contributing files to this model (top-most first). */
  sources: string[];
}

/** Folders under /vehicles/ that are not drivable models. */
const NOT_MODELS = new Set(['common']);

/** Lists the vehicles visible through the VFS, built from file listings only (no file reads). */
export function buildVehicleCatalog(vfs: VirtualFS): VehicleEntry[] {
  const byModel = new Map<string, VehicleEntry>();
  for (const f of vfs.list('/vehicles/')) {
    const seg = vsegments(f.vpath);
    if (seg.length < 3) continue;
    const model = seg[1]!;
    const key = model.toLowerCase();
    if (NOT_MODELS.has(key)) continue;

    let v = byModel.get(key);
    if (!v) {
      v = { model, configs: [], jbeamCount: 0, sources: [] };
      byModel.set(key, v);
    }
    if (!v.sources.includes(f.source.label)) v.sources.push(f.source.label);

    const ext = vextname(f.vpath);
    // .pc files sit directly in the model folder
    if (ext === '.pc' && seg.length === 3) v.configs.push(f.vpath);
    else if (ext === '.jbeam') v.jbeamCount++;
  }

  // a model must have jbeam to be renderable
  return [...byModel.values()]
    .filter((v) => v.jbeamCount > 0)
    .map((v) => ({ ...v, configs: v.configs.sort((a, b) => vbasename(a).localeCompare(vbasename(b))) }))
    .sort((a, b) => a.model.localeCompare(b.model));
}
