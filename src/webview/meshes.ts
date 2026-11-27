// Flexbody + prop meshes and light gizmos in the webview: geometry per mesh key, one unlit material
// per slot, compressed textures.
import * as THREE from 'three';
import type {
  FlexbodyMsg,
  MaterialMsg,
  MeshDataMsg,
  PropMsg,
  SrcRef,
  TextureMsg,
  VehicleLoadedMsg,
  WebviewToHost,
} from '../protocol/messages';

/** Anything drawn from a jbeam row: a flexbody, a prop mesh, or a light prop. */
export interface Instance {
  kind: 'flexbody' | 'prop' | 'light';
  mesh: string;
  func?: string;
  partPath: string;
  src?: SrcRef;
  shownInGame: boolean;
  materialOverride: Array<[string, string]>;
}

const VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vViewPos;
void main() {
  vUv = uv;
  vNormal = normalMatrix * normal;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
uniform sampler2D map;
uniform float hasMap;
uniform sampler2D opacityMap;
uniform float hasOpacityMap;
uniform vec4 color;
uniform float cutoff;
uniform float opaque;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vViewPos;
void main() {
  vec4 base = color;
  if (hasMap > 0.5) base *= texture2D(map, vUv);
  if (hasOpacityMap > 0.5) base.a *= texture2D(opacityMap, vUv).r;
  if (base.a < cutoff) discard;
  // Opaque materials: the texture's alpha is not opacity (BeamNG often packs other data there).
  // Writing it out made meshes "see-through" to the page behind the canvas.
  if (opaque > 0.5) base.a = 1.0;
  vec3 n = normalize(vNormal);
  // unlit: a cheap view-angle term so shapes stay readable without any lights
  float shade = 0.55 + 0.45 * abs(dot(n, normalize(-vViewPos)));
  gl_FragColor = linearToOutputTexel(vec4(base.rgb * shade, base.a));
}`;

const FORMATS: Record<string, { format: THREE.CompressedPixelFormat; ext: string }> = {
  bc1: { format: THREE.RGBA_S3TC_DXT1_Format, ext: 'WEBGL_compressed_texture_s3tc' },
  bc2: { format: THREE.RGBA_S3TC_DXT3_Format, ext: 'WEBGL_compressed_texture_s3tc' },
  bc3: { format: THREE.RGBA_S3TC_DXT5_Format, ext: 'WEBGL_compressed_texture_s3tc' },
  bc4: { format: THREE.RED_RGTC1_Format, ext: 'EXT_texture_compression_rgtc' },
  bc5: { format: THREE.RED_GREEN_RGTC2_Format, ext: 'EXT_texture_compression_rgtc' },
  bc7: { format: THREE.RGBA_BPTC_Format, ext: 'EXT_texture_compression_bptc' },
};

type Send = (m: WebviewToHost) => void;

interface TexSlot {
  material: THREE.ShaderMaterial;
  uniform: 'map' | 'opacityMap';
  srgb: boolean;
}

interface Pending {
  inst: Instance;
  meshKey: string;
  /** flexbody: full matrix; prop: target position for the mesh origin */
  matrix?: number[];
  targetPos?: [number, number, number];
  /** column-major 3x3 orientation for the mesh's local geometry (relocated props) */
  targetRot?: number[];
}

export class MeshLayer {
  readonly root = new THREE.Group();
  private pending: Pending[] = [];
  private paints: VehicleLoadedMsg['paints'] = [];
  private readonly geometries = new Map<string, THREE.BufferGeometry>();
  private readonly objects: Array<{ obj: THREE.Object3D; inst: Instance }> = [];
  private materialDefs: Record<string, MaterialMsg | null> = {};
  private readonly materials = new Map<string, THREE.ShaderMaterial>();
  private readonly textures = new Map<string, THREE.Texture>();
  private readonly pendingTex = new Map<string, TexSlot[]>();
  private readonly overlays: THREE.Object3D[] = [];
  readonly caps: Set<string>;
  private readonly warned = new Set<string>();
  private readonly fallback: THREE.ShaderMaterial;
  private readonly lightGeo = new THREE.SphereGeometry(0.03, 12, 8);

  constructor(
    parent: THREE.Object3D,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly send: Send,
  ) {
    parent.add(this.root);
    this.caps = new Set(
      ['WEBGL_compressed_texture_s3tc', 'WEBGL_compressed_texture_s3tc_srgb', 'EXT_texture_compression_rgtc', 'EXT_texture_compression_bptc'].filter(
        (e) => renderer.extensions.has(e),
      ),
    );
    this.send({ type: 'capabilities', compressed: [...this.caps] });
    this.fallback = this.makeMaterial(null);
  }

  /** Counts for the HUD. */
  counts(): { flexbodies: number; props: number; lights: number } {
    const c = { flexbodies: 0, props: 0, lights: 0 };
    for (const { inst } of this.objects) c[inst.kind === 'flexbody' ? 'flexbodies' : inst.kind === 'prop' ? 'props' : 'lights']++;
    return c;
  }

  clear(): void {
    for (const { obj } of this.objects) this.root.remove(obj);
    this.objects.length = 0;
    for (const g of this.geometries.values()) g.dispose();
    this.geometries.clear();
    for (const m of this.materials.values()) m.dispose();
    this.materials.clear();
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    this.pendingTex.clear();
    this.materialDefs = {};
    this.clearOverlays();
  }

  setVehicle(data: VehicleLoadedMsg): void {
    this.clear();
    this.paints = data.paints;
    this.pending = [];
    for (const fb of data.flexbodies) {
      if (!fb.meshKey) continue;
      this.pending.push({ inst: flexInst(fb), meshKey: fb.meshKey, matrix: fb.matrix });
    }
    for (const p of data.props) {
      if (p.light) {
        this.addLight(p);
        continue;
      }
      if (!p.meshKey) continue;
      this.pending.push({ inst: propInst(p), meshKey: p.meshKey, targetPos: p.targetPos, targetRot: p.targetRot });
    }
  }

  private addLight(p: PropMsg): void {
    const l = p.light!;
    const pos = p.targetPos ?? [0, 0, 0];
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(l.color[0], l.color[1], l.color[2]), transparent: true, opacity: 0.85 });
    const sphere = new THREE.Mesh(this.lightGeo, mat);
    sphere.position.set(pos[0], pos[1], pos[2]);
    const ring = new THREE.Mesh(this.lightGeo, new THREE.MeshBasicMaterial({ color: 0x000000, wireframe: true, transparent: true, opacity: 0.6 }));
    ring.scale.setScalar(1.25);
    sphere.add(ring);
    const inst: Instance = { kind: 'light', mesh: p.mesh, func: p.func, partPath: p.partPath, src: p.src, shownInGame: true, materialOverride: [] };
    sphere.userData.inst = inst;
    this.root.add(sphere);
    this.objects.push({ obj: sphere, inst });
  }

  addMesh(m: MeshDataMsg): void {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
    g.setIndex(new THREE.BufferAttribute(m.indices, 1));
    if (m.normals.length === m.positions.length) g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
    else g.computeVertexNormals();
    m.groups.forEach((grp, i) => g.addGroup(grp.start, grp.count, i));
    g.userData.slots = m.groups.map((grp) => grp.material);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    this.geometries.set(m.key, g);

    for (const p of this.pending) {
      if (p.meshKey !== m.key) continue;
      const mats = (g.userData.slots as string[]).map((slot) => this.materialFor(override(slot, p.inst)));
      const obj = new THREE.Mesh(g, mats);
      obj.matrixAutoUpdate = false;
      obj.matrix.copy(placementMatrix(p, m));
      obj.matrixWorldNeedsUpdate = true;
      obj.userData.inst = p.inst;
      this.root.add(obj);
      this.objects.push({ obj, inst: p.inst });
    }
  }

  setMaterials(defs: Record<string, MaterialMsg | null>): void {
    this.materialDefs = { ...this.materialDefs, ...defs };
    for (const { obj, inst } of this.objects) {
      if (!(obj instanceof THREE.Mesh) || inst.kind === 'light') continue;
      const slots = obj.geometry.userData.slots as string[];
      obj.material = slots.map((slot) => this.materialFor(override(slot, inst)));
    }
  }

  /** Material for a slot name (created once; textures requested lazily). */
  private materialFor(slot: string): THREE.ShaderMaterial {
    if (!(slot in this.materialDefs)) return this.fallback;
    let m = this.materials.get(slot);
    if (m) return m;
    const def = this.materialDefs[slot] ?? null;
    m = this.makeMaterial(def);
    this.materials.set(slot, m);
    if (def?.maps.baseColor) this.useTexture(def.maps.baseColor, { material: m, uniform: 'map', srgb: true });
    if (def?.maps.opacity) this.useTexture(def.maps.opacity, { material: m, uniform: 'opacityMap', srgb: false });
    return m;
  }

  private makeMaterial(def: MaterialMsg | null): THREE.ShaderMaterial {
    const f = def?.baseColorFactor ?? [0.6, 0.6, 0.62, 1];
    const color = new THREE.Vector4(f[0], f[1], f[2], f[3]);
    if (def?.usesPaint && this.paints[0]) {
      const p = this.paints[0].baseColor;
      color.set(color.x * p[0], color.y * p[1], color.z * p[2], color.w);
    }
    if (def?.opacityFactor !== undefined) color.w *= def.opacityFactor;
    // only materials that actually blend are transparent (see MaterialIndex.translucent)
    const transparent = !!def?.translucent;
    const decal = !!def?.decal;
    return new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        map: { value: null },
        hasMap: { value: 0 },
        opacityMap: { value: null },
        hasOpacityMap: { value: 0 },
        color: { value: color },
        cutoff: { value: def?.alphaTest ? Math.max(def.alphaRef / 255, 0.01) : -1 },
        opaque: { value: transparent ? 0 : 1 },
      },
      transparent,
      // blended materials don't write depth (unless translucentZWrite), opaque ones always do
      depthWrite: !transparent || !!def?.zWrite,
      // decals sit exactly on other surfaces; pull them forward instead of z-fighting
      polygonOffset: decal,
      polygonOffsetFactor: decal ? -1 : 0,
      polygonOffsetUnits: decal ? -4 : 0,
      // winding of converted shapes is not guaranteed; drawing both sides is cheap without lighting
      side: THREE.DoubleSide,
    });
  }

  private useTexture(vpath: string, slot: TexSlot): void {
    const key = `${vpath}|${slot.srgb ? 's' : 'l'}`;
    const t = this.textures.get(key);
    if (t) {
      this.bind(slot, t);
      return;
    }
    const waiting = this.pendingTex.get(vpath);
    if (waiting) {
      waiting.push(slot);
      return;
    }
    this.pendingTex.set(vpath, [slot]);
    this.send({ type: 'texture/request', vpath });
  }

  private bind(slot: TexSlot, t: THREE.Texture): void {
    slot.material.uniforms[slot.uniform]!.value = t;
    slot.material.uniforms[slot.uniform === 'map' ? 'hasMap' : 'hasOpacityMap']!.value = 1;
  }

  async onTexture(msg: TextureMsg): Promise<void> {
    const slots = this.pendingTex.get(msg.vpath) ?? [];
    this.pendingTex.delete(msg.vpath);
    if (msg.kind === 'error') {
      this.warnOnce(`tex:${msg.vpath}`, `Texture ${msg.vpath}: ${msg.message}`);
      return;
    }
    for (const srgb of [true, false]) {
      const users = slots.filter((s) => s.srgb === srgb);
      if (!users.length) continue;
      const tex = await this.makeTexture(msg, srgb);
      if (!tex) continue;
      this.textures.set(`${msg.vpath}|${srgb ? 's' : 'l'}`, tex);
      for (const s of users) this.bind(s, tex);
    }
  }

  private async makeTexture(msg: Exclude<TextureMsg, { kind: 'error' }>, srgb: boolean): Promise<THREE.Texture | undefined> {
    let tex: THREE.Texture;
    if (msg.kind === 'image') {
      const bmp = await createImageBitmap(new Blob([msg.bytes as BlobPart], { type: msg.mime }), { imageOrientation: 'none' });
      tex = new THREE.Texture(bmp);
      tex.flipY = false;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
    } else if (msg.format === 'rgba8') {
      const mips = msg.mips.map((data, i) => ({ data, width: Math.max(1, msg.width >> i), height: Math.max(1, msg.height >> i) }));
      const d = new THREE.DataTexture(mips[0]!.data, msg.width, msg.height, THREE.RGBAFormat);
      d.mipmaps = msg.completeChain ? (mips as unknown as THREE.DataTexture['mipmaps']) : [];
      d.minFilter = msg.completeChain ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      tex = d;
    } else {
      const f = FORMATS[msg.format];
      if (!f || !this.caps.has(f.ext)) {
        this.warnOnce(`fmt:${msg.format}`, `This GPU/webview cannot decode ${msg.format.toUpperCase()} textures (${f?.ext}); those maps are skipped.`);
        return undefined;
      }
      const mips = msg.mips.map((data, i) => ({ data, width: Math.max(1, msg.width >> i), height: Math.max(1, msg.height >> i) }));
      const c = new THREE.CompressedTexture(mips as unknown as ImageData[], msg.width, msg.height, f.format);
      c.minFilter = msg.completeChain ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      c.generateMipmaps = false;
      tex = c;
    }
    let useSrgb = srgb;
    if (srgb && msg.kind === 'compressed' && ['bc1', 'bc2', 'bc3'].includes(msg.format) && !this.caps.has('WEBGL_compressed_texture_s3tc_srgb')) {
      useSrgb = false; // no sRGB DXT support: upload as linear (slightly too bright) rather than fail
    }
    tex.colorSpace = useSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    tex.needsUpdate = true;
    return tex;
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.send({ type: 'log', level: 'warn', message });
  }

  updateVisibility(
    isHidden: (partPath: string) => boolean,
    show: { flexbodies: boolean; props: boolean; lights: boolean; unbound: boolean },
  ): void {
    for (const { obj, inst } of this.objects) {
      const kindOn = inst.kind === 'flexbody' ? show.flexbodies : inst.kind === 'prop' ? show.props : show.lights;
      obj.visible = kindOn && !isHidden(inst.partPath) && (inst.shownInGame || show.unbound);
    }
  }

  private clearOverlays(): void {
    for (const o of this.overlays) {
      o.parent?.remove(o);
      if (o instanceof THREE.Mesh) (o.material as THREE.Material).dispose();
    }
    this.overlays.length = 0;
  }

  setSelected(partPath: string | undefined): void {
    this.clearOverlays();
    if (partPath === undefined) return;
    for (const { obj, inst } of this.objects) {
      if (inst.partPath !== partPath || !(obj instanceof THREE.Mesh)) continue;
      const o = new THREE.Mesh(
        obj.geometry,
        new THREE.MeshBasicMaterial({ color: 0xffd24a, wireframe: true, transparent: true, opacity: 0.35, depthWrite: false }),
      );
      obj.add(o);
      this.overlays.push(o);
    }
  }

  /** Render flags per material slot (for tests). */
  materialFlags(): Record<string, { transparent: boolean; depthWrite: boolean }> {
    const out: Record<string, { transparent: boolean; depthWrite: boolean }> = {};
    for (const [slot, m] of this.materials) out[slot] = { transparent: m.transparent, depthWrite: m.depthWrite };
    return out;
  }

  pickables(): THREE.Object3D[] {
    return this.objects.filter((m) => m.obj.visible).map((m) => m.obj);
  }
}

/**
 * Where a mesh instance goes. Geometry arrives in shape space (node chain applied).
 * - flexbody: its jbeam transform
 * - relocated prop with orientation: translate(pos) · rot · inverse(nodeMatrix), i.e. local geometry re-oriented
 * - relocated prop without orientation: moved so its origin lands on pos
 * - in-place prop: identity (modelled pose)
 */
export function placementMatrix(p: Pick<Pending, 'matrix' | 'targetPos' | 'targetRot'>, m: Pick<MeshDataMsg, 'origin' | 'nodeMatrix'>): THREE.Matrix4 {
  const out = new THREE.Matrix4();
  if (p.matrix) return out.fromArray(p.matrix);
  if (p.targetPos && p.targetRot) {
    const r = new THREE.Matrix4().setFromMatrix3(new THREE.Matrix3().fromArray(p.targetRot));
    r.setPosition(p.targetPos[0], p.targetPos[1], p.targetPos[2]);
    const inv = new THREE.Matrix4().fromArray(m.nodeMatrix).invert();
    return out.multiplyMatrices(r, inv);
  }
  if (p.targetPos) return out.makeTranslation(p.targetPos[0] - m.origin[0], p.targetPos[1] - m.origin[1], p.targetPos[2] - m.origin[2]);
  return out;
}

function override(slot: string, inst: Instance): string {
  for (const [from, to] of inst.materialOverride) if (from === slot) return to;
  return slot;
}

function flexInst(fb: FlexbodyMsg): Instance {
  return { kind: 'flexbody', mesh: fb.mesh, partPath: fb.partPath, src: fb.src, shownInGame: fb.shownInGame, materialOverride: fb.materialOverride };
}

function propInst(p: PropMsg): Instance {
  return { kind: 'prop', mesh: p.mesh, func: p.func, partPath: p.partPath, src: p.src, shownInGame: true, materialOverride: p.materialOverride };
}
