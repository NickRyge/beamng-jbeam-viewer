import { parseSjson } from '../jbeam/parse/sjson';
import { pmap } from '../util/pmap';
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
  /** info.json "Type" (Car, Truck, Prop, Trailer, …), when known. */
  type?: string;
}

/** Vehicle types listed by default (others: props, trailers, debug … behind the vehicleTypes setting). */
export const DEFAULT_VEHICLE_TYPES = ['Car', 'Truck', 'Heavy Machinery'];

/** Read each model's info.json "Type" (in place). Unknown/missing types stay undefined. */
export async function addVehicleTypes(vfs: VirtualFS, catalog: VehicleEntry[]): Promise<void> {
  await pmap(catalog, 16, async (v) => {
    const p = `/vehicles/${v.model}/info.json`;
    if (!vfs.resolve(p)) return;
    try {
      const info = parseSjson((await vfs.read(p)).toString('utf8'), { spans: false }).value as Record<string, unknown> | undefined;
      if (info && typeof info.Type === 'string') v.type = info.Type;
    } catch {
      /* unreadable info.json: type stays unknown */
    }
  });
}

/**
 * Vehicles to list: the wanted types, anything the workspace mod touches, and vehicles of unknown type
 * (better shown than lost). Returns the visible list and how many were hidden.
 */
export function visibleVehicles(
  catalog: readonly VehicleEntry[],
  types: readonly string[],
  workspaceLabels: ReadonlySet<string>,
): { visible: VehicleEntry[]; hidden: number } {
  const wanted = new Set(types.map((t) => t.toLowerCase()));
  const visible = catalog.filter((v) => !v.type || wanted.has(v.type.toLowerCase()) || v.sources.some((s) => workspaceLabels.has(s)));
  return { visible, hidden: catalog.length - visible.length };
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
