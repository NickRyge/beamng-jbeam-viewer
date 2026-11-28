/**
 * Live reload decisions (pure, no vscode): what kind of file changed, which caches to drop, and which
 * open viewers must re-run. Used by extension.ts's file watchers; unit-tested in test/reload.test.ts.
 */
import { vkey } from '../vfs/vpath';

export type ChangeKind = 'jbeam' | 'pc' | 'material' | 'mesh' | 'texture' | 'other';
export type ChangeType = 'change' | 'create' | 'delete';

export interface FileChange {
  /** VPath ("/vehicles/...") */
  vpath: string;
  type: ChangeType;
}

export function classify(vpath: string): ChangeKind {
  const p = vpath.toLowerCase();
  if (p.endsWith('.jbeam')) return 'jbeam';
  if (p.endsWith('.pc')) return 'pc';
  if (p.endsWith('materials.json')) return 'material';
  if (p.endsWith('.dae') || p.endsWith('.cdae')) return 'mesh';
  if (/\.(dds|png|jpe?g)$/.test(p)) return 'texture';
  return 'other';
}

/** "/vehicles/<dir>/" of a VPath, or undefined if outside vehicles/. */
export function namespaceOfPath(vpath: string): string | undefined {
  const m = /^\/vehicles\/[^/]+\//.exec(vkey(vpath));
  return m?.[0];
}

export interface ReloadPlan {
  /** New/deleted files: source listings are stale, everything must be remounted. */
  remount: boolean;
  /** Namespaces whose part index must be rebuilt. */
  parts: Set<string>;
  /** Namespaces whose material index must be rebuilt. */
  materials: Set<string>;
  /** Namespaces whose mesh index must be rebuilt. */
  meshes: Set<string>;
  /** Namespaces with a relevant change other than a .pc (jbeam, material, mesh, texture). */
  content: Set<string>;
  /** Changed .pc files (lower-cased VPaths). */
  configs: Set<string>;
  /** Only .jbeam text changed: viewers can update nodes/beams in place, keeping meshes and textures. */
  structureOnly: boolean;
}

export function planReload(changes: readonly FileChange[]): ReloadPlan {
  const plan: ReloadPlan = { remount: false, parts: new Set(), materials: new Set(), meshes: new Set(), content: new Set(), configs: new Set(), structureOnly: true };
  for (const c of changes) {
    const kind = classify(c.vpath);
    if (kind === 'other') continue;
    const ns = namespaceOfPath(c.vpath);
    if (!ns) continue;
    if (c.type !== 'change') plan.remount = true;
    if (kind !== 'jbeam' || c.type !== 'change') plan.structureOnly = false;
    if (kind === 'pc') {
      plan.configs.add(vkey(c.vpath));
      continue;
    }
    plan.content.add(ns);
    if (kind === 'jbeam') plan.parts.add(ns);
    if (kind === 'material') plan.materials.add(ns);
    if (kind === 'mesh') plan.meshes.add(ns);
  }
  if (!plan.parts.size) plan.structureOnly = false;
  return plan;
}

export interface ViewRef {
  model: string;
  /** VPath of the .pc, if any */
  config?: string;
}

/** Reload a viewer when its own .pc changed, or anything relevant changed in its vehicle dir or common. */
export function affectsView(plan: ReloadPlan, view: ViewRef): boolean {
  if (view.config && plan.configs.has(vkey(view.config))) return true;
  return plan.content.has(`/vehicles/${view.model.toLowerCase()}/`) || plan.content.has('/vehicles/common/');
}
/** Small debouncer: collects calls and fires once `ms` after the last one. */
export class Debouncer<T> {
  private items: T[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    private readonly ms: number,
    private readonly fire: (items: T[]) => void,
  ) {}
  push(item: T): void {
    this.items.push(item);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const items = this.items;
      this.items = [];
      this.timer = undefined;
      this.fire(items);
    }, this.ms);
  }
  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
  }
}
