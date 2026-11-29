/**
 * Host-side asset service for one vehicle view: finds flexbody meshes in .cdae files, extracts
 * their geometry, resolves materials, and loads textures on request.
 */
import { decodeCdae, type CdaeShape } from '../mesh/cdae';
import { extractObject, type MeshGeometry } from '../mesh/geometry';
import { extractDaeObject, parseDae, type DaeShape } from '../mesh/dae';
import { MeshIndex, type MeshNamespace, type ShapeFileRef } from '../mesh/MeshIndex';
import { MaterialIndex, type MaterialDef, type MaterialNamespace } from '../material/MaterialIndex';
import { skinCandidates, type Skin } from '../jbeam/assemble/skins';
import type { JFlexbody } from '../jbeam/assemble/assemble';
import type { DiagnosticMsg, MaterialMsg, MeshDataMsg, TextureMsg } from '../protocol/messages';
import { parseDds } from '../texture/dds';
import type { VirtualFS } from '../vfs/VirtualFS';

export function meshKeyOf(ref: ShapeFileRef, object: string): string {
  return `${ref.vpath}#${object}`;
}

/** A decoded shape file of either format. */
type LoadedShape = { format: 'cdae'; shape: CdaeShape } | { format: 'dae'; shape: DaeShape };

function extractFrom(s: LoadedShape, object: string): MeshGeometry | undefined {
  return s.format === 'cdae' ? extractObject(s.shape, object) : extractDaeObject(s.shape, object);
}

/** Small LRU of decoded shapes (etk800.cdae decodes in ~90 ms; avoid repeating it). */
class ShapeCache {
  private readonly map = new Map<string, Promise<LoadedShape>>();
  constructor(private readonly max = 6) {}
  /** Keyed by content fingerprint, so an edited/re-exported file is decoded again. */
  async get(ref: ShapeFileRef): Promise<LoadedShape> {
    const key = `${ref.source.id}|${ref.vpath}|${await ref.source.fingerprint(ref.vpath)}`;
    let p = this.map.get(key);
    if (p) {
      this.map.delete(key);
      this.map.set(key, p);
      return p;
    }
    p = ref.source.read(ref.vpath).then((b): LoadedShape => (ref.format === 'dae' ? { format: 'dae', shape: parseDae(b.toString('utf8')) } : { format: 'cdae', shape: decodeCdae(b) }));
    this.map.set(key, p);
    p.catch(() => this.map.delete(key));
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
    return p;
  }
}

const shapeCache = new ShapeCache();

export interface ResolvedFlexbodies {
  /** flexbody index -> mesh key (undefined if not found) */
  keys: Array<string | undefined>;
  /** mesh key -> where to load it */
  refs: Map<string, { ref: ShapeFileRef; object: string }>;
  diagnostics: DiagnosticMsg[];
}

export class SceneAssets {
  private meshNs: MeshNamespace[] = [];
  private matNs: MaterialNamespace[] = [];

  constructor(
    private readonly vfs: VirtualFS,
    private readonly meshIndex: MeshIndex,
    private readonly materialIndex: MaterialIndex,
  ) {}

  async prepare(model: string): Promise<DiagnosticMsg[]> {
    [this.meshNs, this.matNs] = await Promise.all([this.meshIndex.forVehicle(model), this.materialIndex.forVehicle(model)]);
    const diags: DiagnosticMsg[] = [];
    for (const ns of this.meshNs) {
      for (const d of ns.diagnostics) diags.push({ severity: d.severity, message: d.message, src: { vpath: d.vpath, line: 0, col: 0 } });
    }
    return diags;
  }

  /** Resolve mesh object names (flexbodies and props) to mesh keys; lights resolve to undefined. */
  resolveFlexbodies(flexbodies: Array<Pick<JFlexbody, 'mesh' | 'src'>>): ResolvedFlexbodies {
    const out: ResolvedFlexbodies = { keys: [], refs: new Map(), diagnostics: [] };
    const reported = new Set<string>();
    for (const fb of flexbodies) {
      if (fb.mesh === 'SPOTLIGHT' || fb.mesh === 'POINTLIGHT') {
        out.keys.push(undefined);
        continue;
      }
      const ref = MeshIndex.find(fb.mesh, this.meshNs);
      if (!ref) {
        out.keys.push(undefined);
        if (!reported.has(fb.mesh)) {
          reported.add(fb.mesh);
          out.diagnostics.push({ severity: 'error', message: `Mesh "${fb.mesh}" not found in any shape file of the vehicle dir or common`, src: fb.src });
        }
        continue;
      }
      const key = meshKeyOf(ref, fb.mesh);
      out.keys.push(key);
      out.refs.set(key, { ref, object: fb.mesh });
    }
    return out;
  }

  /** Load all meshes, grouped by file so each shape decodes once. */
  async loadMeshes(
    refs: ResolvedFlexbodies['refs'],
    onMesh: (m: MeshDataMsg) => void,
    diags: DiagnosticMsg[],
  ): Promise<Set<string>> {
    const byFile = new Map<string, Array<{ key: string; ref: ShapeFileRef; object: string }>>();
    for (const [key, r] of refs) {
      const fk = `${r.ref.source.id}|${r.ref.vpath}`;
      byFile.set(fk, [...(byFile.get(fk) ?? []), { key, ...r }]);
    }
    const materials = new Set<string>();
    for (const items of byFile.values()) {
      let shape: LoadedShape;
      try {
        shape = await shapeCache.get(items[0]!.ref);
      } catch (e) {
        diags.push({ severity: 'error', message: `Could not decode ${items[0]!.ref.vpath}: ${String(e)}`, src: { vpath: items[0]!.ref.vpath, line: 0, col: 0 } });
        continue;
      }
      for (const it of items) {
        const g = extractFrom(shape, it.object);
        if (!g) {
          diags.push({ severity: 'warning', message: `Mesh "${it.object}" has no visible geometry in ${it.ref.vpath}` });
          continue;
        }
        for (const grp of g.groups) materials.add(grp.material);
        onMesh({ key: it.key, ...g });
      }
    }
    return materials;
  }

  private glowMap = new Map<string, { off?: string }>();

  /** Light slots: mesh material name -> real material (the "off" state). */
  setGlowMap(glowMap: Map<string, { off?: string }>): void {
    this.glowMap = glowMap;
  }

  /** The material a mesh slot actually uses (glowMap redirect, or itself). */
  private skins: Skin[] = [];

  /** Active skins of the vehicle (see jbeam/assemble/skins.ts). */
  setSkins(skins: Skin[]): void {
    this.skins = skins;
  }

  /** Skinned variant of a material, if the vehicle's skins define one ("M.skin.name", "M.skin_x.name"). */
  private skinned(name: string): string | undefined {
    return skinCandidates(name, this.skins).find((c) => MaterialIndex.find(c, this.matNs));
  }

  /** The material a mesh slot actually uses: skin variant, else glowMap redirect (also skinned), else itself. */
  effectiveName(slot: string): string {
    const direct = this.skinned(slot);
    if (direct) return direct;
    const glow = this.glowMap.get(slot)?.off;
    if (glow) return this.skinned(glow) ?? glow;
    return slot;
  }

  material(slot: string): MaterialMsg | null {
    const m = MaterialIndex.find(this.effectiveName(slot), this.matNs);
    return m ? toMsg(m) : null;
  }

  /**
   * Skin editor on a config without a skin: a skin material the vehicle offers for this mesh material
   * ("<slot>.skin.<any>", stage 1 colour on the skin UV), so the editor has a layout, a mask and a skin stage
   * to paint into. Undefined when a global skin is equipped (the editor uses that) or none exists.
   * Alphabetically first, so the choice is stable.
   */
  skinTemplate(slot: string): MaterialMsg | undefined {
    if (this.skins.some((s) => s.slot === 'skin')) return undefined;
    const prefix = `${slot}.skin.`;
    const names = new Set<string>();
    for (const ns of this.matNs) for (const k of ns.byMapTo.keys()) if (k.startsWith(prefix)) names.add(k);
    for (const name of [...names].sort()) {
      const m = MaterialIndex.find(name, this.matNs);
      if (m?.layer2 && (m.layer2.uv.baseColor ?? 0) === 1) return toMsg(m);
    }
    return undefined;
  }

  materialDiagnostics(slots: Iterable<string>): DiagnosticMsg[] {
    const out: DiagnosticMsg[] = [];
    const used = new Set<string>();
    for (const slot of slots) {
      if (!slot) continue;
      const name = this.effectiveName(slot);
      used.add(name);
      if (!MaterialIndex.find(name, this.matNs)) {
        const via = name !== slot ? ` (glowMap slot "${slot}")` : '';
        out.push({ severity: 'warning', message: `Material "${name}"${via} is not defined in any materials.json of the vehicle dir or common (shown untextured)` });
      }
    }
    for (const ns of this.matNs) {
      for (const miss of ns.missingTextures) {
        if (!used.has(miss.material)) continue;
        out.push({ severity: 'warning', message: `Material "${miss.material}": texture "${miss.path}" not found`, src: { vpath: miss.file, line: 0, col: 0 } });
      }
    }
    return out;
  }

  async texture(vpath: string): Promise<TextureMsg> {
    try {
      const buf = await this.vfs.read(vpath);
      if (/\.dds$/i.test(vpath)) {
        const t = parseDds(buf);
        return { vpath, kind: 'compressed', format: t.format as 'rgba8', srgb: t.srgb, width: t.width, height: t.height, mips: t.mips.map((m) => Uint8Array.from(m)), completeChain: t.completeChain };
      }
      const mime = /\.png$/i.test(vpath) ? 'image/png' : 'image/jpeg';
      return { vpath, kind: 'image', mime, bytes: Uint8Array.from(buf) };
    } catch (e) {
      return { vpath, kind: 'error', message: e instanceof Error ? e.message : String(e) };
    }
  }
}

/** A material definition as the webview gets it. */
function toMsg(m: MaterialDef): MaterialMsg {
  return {
    name: m.name,
    maps: m.maps,
    uv: m.uv,
    layer2: m.layer2,
    baseColorFactor: m.baseColorFactor,
    roughnessFactor: m.roughnessFactor,
    metallicFactor: m.metallicFactor,
    clearCoatFactor: m.clearCoatFactor,
    clearCoatRoughness: m.clearCoatRoughness,
    opacityFactor: m.opacityFactor,
    emissiveFactor: m.emissiveFactor,
    alphaTest: m.alphaTest,
    alphaRef: m.alphaRef,
    translucent: m.translucent,
    zWrite: m.zWrite,
    doubleSided: m.doubleSided,
    usesPaint: m.usesPaint,
    decal: m.decal,
    src: m.src,
  };
}
