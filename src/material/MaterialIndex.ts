/**
 * Materials from `*.materials.json` in the vehicle dir and common (vehicle dir wins), keyed by
 * `mapTo` (what the mesh's material slot is named) and by `name`.
 *
 * Supports v1.5 PBR stages (baseColorMap, normalMap, roughnessMap, metallicMap,
 * ambientOcclusionMap, opacityMap, emissiveMap, + factors) and legacy v0 keys
 * (colorMap/diffuseMap, diffuseColor, specularMap) mapped onto the same layers.
 *
 * Texture paths in materials often say `.png` while the game ships `.dds` (sometimes `.DDS`).
 * resolveTexture tries the exact path, then the other extensions.
 */
import { LineIndex } from '../jbeam/parse/LineIndex';
import { parseSjson } from '../jbeam/parse/sjson';
import { namespaceOf } from '../jbeam/index/PartIndex';
import { pmap } from '../util/pmap';
import type { VirtualFS } from '../vfs/VirtualFS';
import { normalizeVPath } from '../vfs/vpath';

export type LayerKind = 'baseColor' | 'normal' | 'roughness' | 'metallic' | 'ao' | 'opacity' | 'emissive';

export const LAYER_KEYS: Record<LayerKind, string[]> = {
  baseColor: ['baseColorMap', 'colorMap', 'diffuseMap'],
  normal: ['normalMap'],
  roughness: ['roughnessMap'],
  metallic: ['metallicMap'],
  ao: ['ambientOcclusionMap'],
  opacity: ['opacityMap'],
  emissive: ['emissiveMap'],
};

export interface MaterialDef {
  name: string;
  mapTo: string;
  version: number;
  /** Resolved texture VPaths for stage 0, per layer (missing = no map or file not found). */
  maps: Partial<Record<LayerKind, string>>;
  /** Map paths as written, for diagnostics. */
  rawMaps: Partial<Record<LayerKind, string>>;
  baseColorFactor: [number, number, number, number];
  roughnessFactor?: number;
  metallicFactor?: number;
  opacityFactor?: number;
  emissiveFactor?: [number, number, number];
  alphaTest: boolean;
  alphaRef: number;
  /**
   * Effectively blended. BeamNG flags many opaque materials `translucent` with
   * `translucentBlendOp: "None"` (the ETK800 body, light housings: 200+ in etk800+common). That means
   * no blending, so they are opaque here. Only a blend op (PreMulAlpha, LerpAlpha, …, default LerpAlpha) blends.
   */
  translucent: boolean;
  /** translucentZWrite: blended but still writes depth. */
  zWrite: boolean;
  doubleSided: boolean;
  /** Colour comes from the vehicle paint (instanceDiffuse / colour palette). */
  usesPaint: boolean;
  /** materialTagN == "decal" */
  decal: boolean;
  file: string;
  /** Where the material is defined (its key in the materials.json). */
  src?: { vpath: string; line: number; col: number };
}

export interface MaterialNamespace {
  namespace: string;
  byMapTo: Map<string, MaterialDef>;
  files: number;
  missingTextures: Array<{ material: string; path: string; file: string }>;
}

function num(v: unknown, d: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function color4(v: unknown): [number, number, number, number] | undefined {
  if (Array.isArray(v) && v.length >= 3 && v.every((x) => typeof x === 'number')) {
    const n = v as number[];
    return [n[0]!, n[1]!, n[2]!, n.length > 3 ? n[3]! : 1];
  }
  return undefined;
}

/** Resolve a texture reference from a materials file to a VPath that exists. */
export function resolveTexture(vfs: VirtualFS, ref: string, materialFile: string): string | undefined {
  if (!ref) return undefined;
  let p = ref.replace(/\\/g, '/');
  if (!p.startsWith('/') && !/^vehicles\//i.test(p) && !/^art\//i.test(p) && !/^levels\//i.test(p)) {
    // bare name: relative to the materials file
    p = materialFile.slice(0, materialFile.lastIndexOf('/') + 1) + p;
  }
  p = normalizeVPath(p);
  const candidates = [p];
  const dot = p.lastIndexOf('.');
  const stem = dot > p.lastIndexOf('/') ? p.slice(0, dot) : p;
  for (const ext of ['.dds', '.png', '.jpg', '.jpeg']) if (stem + ext !== p) candidates.push(stem + ext);
  return candidates.find((c) => vfs.resolve(c));
}

function parseMaterial(vfs: VirtualFS, key: string, raw: Record<string, unknown>, file: string, missing: MaterialNamespace['missingTextures']): MaterialDef | undefined {
  if (raw.class !== undefined && raw.class !== 'Material') return undefined;
  const stages = Array.isArray(raw.Stages) ? raw.Stages : [];
  const s0 = (stages[0] && typeof stages[0] === 'object' ? stages[0] : {}) as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name : key;
  const mapTo = typeof raw.mapTo === 'string' ? raw.mapTo : name;
  const maps: MaterialDef['maps'] = {};
  const rawMaps: MaterialDef['rawMaps'] = {};
  for (const layer of Object.keys(LAYER_KEYS) as LayerKind[]) {
    for (const k of LAYER_KEYS[layer]) {
      const ref = s0[k];
      if (typeof ref !== 'string' || !ref) continue;
      rawMaps[layer] = ref;
      if (ref.startsWith('@')) break; // render target (screens, license plates): generated at runtime
      const resolved = resolveTexture(vfs, ref, file);
      if (resolved) maps[layer] = resolved;
      else missing.push({ material: name, path: ref, file });
      break;
    }
  }
  const version = num(raw.version, 0);
  const base = color4(s0.baseColorFactor) ?? color4(s0.diffuseColor) ?? [1, 1, 1, 1];
  const emissive = color4(s0.emissiveFactor);
  return {
    name,
    mapTo,
    version,
    maps,
    rawMaps,
    baseColorFactor: base,
    roughnessFactor: typeof s0.roughnessFactor === 'number' ? s0.roughnessFactor : undefined,
    metallicFactor: typeof s0.metallicFactor === 'number' ? s0.metallicFactor : undefined,
    opacityFactor: typeof s0.opacityFactor === 'number' ? s0.opacityFactor : undefined,
    emissiveFactor: emissive ? [emissive[0], emissive[1], emissive[2]] : undefined,
    alphaTest: raw.alphaTest === true,
    alphaRef: num(raw.alphaRef, 0),
    translucent: raw.translucent === true && raw.translucentBlendOp !== 'None',
    zWrite: raw.translucentZWrite === true,
    doubleSided: raw.doubleSided === true,
    usesPaint: s0.instanceDiffuse === true || raw.instanceDiffuse === true || typeof s0.colorPaletteMap === 'string',
    decal: Object.keys(raw).some((k) => /^materialTag\d+$/.test(k) && raw[k] === 'decal'),
    file,
  };
}

export class MaterialIndex {
  private readonly namespaces = new Map<string, Promise<MaterialNamespace>>();

  constructor(private readonly vfs: VirtualFS) {}

  namespace(nameOrPath: string): Promise<MaterialNamespace> {
    const ns = namespaceOf(nameOrPath);
    let p = this.namespaces.get(ns);
    if (!p) {
      p = this.build(ns);
      this.namespaces.set(ns, p);
      p.catch(() => this.namespaces.delete(ns));
    }
    return p;
  }

  forVehicle(model: string): Promise<MaterialNamespace[]> {
    return Promise.all([this.namespace(model), this.namespace('common')]);
  }

  static find(name: string, order: readonly MaterialNamespace[]): MaterialDef | undefined {
    for (const ns of order) {
      const m = ns.byMapTo.get(name);
      if (m) return m;
    }
    return undefined;
  }

  invalidate(vpath?: string): void {
    if (!vpath) this.namespaces.clear();
    else this.namespaces.delete(namespaceOf(vpath));
  }

  private async build(ns: string): Promise<MaterialNamespace> {
    const files = this.vfs
      .list(ns)
      .filter((f) => /materials\.json$/i.test(f.vpath))
      .sort((a, b) => a.vpath.localeCompare(b.vpath));
    const out: MaterialNamespace = { namespace: ns, byMapTo: new Map(), files: files.length, missingTextures: [] };
    const parsed = await pmap(files, 16, async (f) => {
      const text = (await f.source.read(f.vpath)).toString('utf8');
      return { res: parseSjson(text), text };
    });
    files.forEach((f, i) => {
      const { res, text } = parsed[i]!;
      const root = res.value;
      if (!root || typeof root !== 'object' || Array.isArray(root)) return;
      const rootSpans = res.spans.get(root);
      let lines: LineIndex | undefined;
      for (const [key, raw] of Object.entries(root as Record<string, unknown>)) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const m = parseMaterial(this.vfs, key, raw as Record<string, unknown>, f.vpath, out.missingTextures);
        if (!m) continue;
        const ks = rootSpans?.kind === 'object' ? rootSpans.keys.get(key) : undefined;
        if (ks) {
          lines ??= new LineIndex(text);
          m.src = { vpath: f.vpath, ...lines.position(ks.key.start) };
        }
        if (!out.byMapTo.has(m.mapTo)) out.byMapTo.set(m.mapTo, m);
        if (!out.byMapTo.has(m.name)) out.byMapTo.set(m.name, m);
      }
    });
    return out;
  }
}
