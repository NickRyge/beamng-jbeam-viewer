// Flexbody meshes in the webview: geometry per mesh key, one unlit material per slot, compressed textures.
import * as THREE from 'three';
import type { FlexbodyMsg, MaterialMsg, MeshDataMsg, TextureMsg, VehicleLoadedMsg, WebviewToHost } from '../protocol/messages';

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
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vViewPos;
void main() {
  vec4 base = color;
  if (hasMap > 0.5) base *= texture2D(map, vUv);
  if (hasOpacityMap > 0.5) base.a *= texture2D(opacityMap, vUv).r;
  if (base.a < cutoff) discard;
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

export class MeshLayer {
  readonly root = new THREE.Group();
  private flexbodies: FlexbodyMsg[] = [];
  private paints: VehicleLoadedMsg['paints'] = [];
  private readonly geometries = new Map<string, THREE.BufferGeometry>();
  private readonly meshes: Array<{ obj: THREE.Mesh; fb: FlexbodyMsg }> = [];
  private materialDefs: Record<string, MaterialMsg | null> = {};
  private readonly materials = new Map<string, THREE.ShaderMaterial>();
  private readonly textures = new Map<string, THREE.Texture>();
  private readonly pendingTex = new Map<string, TexSlot[]>();
  private readonly overlays: THREE.Mesh[] = [];
  readonly caps: Set<string>;
  private warned = new Set<string>();
  private readonly fallback: THREE.ShaderMaterial;

  constructor(
    parent: THREE.Object3D,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly send: Send,
  ) {
    parent.add(this.root);
    this.caps = new Set(
      [
        'WEBGL_compressed_texture_s3tc',
        'WEBGL_compressed_texture_s3tc_srgb',
        'EXT_texture_compression_rgtc',
        'EXT_texture_compression_bptc',
      ].filter((e) => renderer.extensions.has(e)),
    );
    this.send({ type: 'capabilities', compressed: [...this.caps] });
    this.fallback = this.makeMaterial(null);
  }

  get count(): number {
    return this.meshes.length;
  }

  clear(): void {
    for (const { obj } of this.meshes) this.root.remove(obj);
    this.meshes.length = 0;
    for (const g of this.geometries.values()) g.dispose();
    this.geometries.clear();
    for (const m of this.materials.values()) m.dispose();
    this.materials.clear();
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    this.pendingTex.clear();
    this.clearOverlays();
  }

  setVehicle(data: VehicleLoadedMsg): void {
    this.clear();
    this.flexbodies = data.flexbodies;
    this.paints = data.paints;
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
    this.geometries.set(m.key, g);

    for (const fb of this.flexbodies) {
      if (fb.meshKey !== m.key) continue;
      const mats = (g.userData.slots as string[]).map((slot) => this.materialFor(this.override(slot, fb)));
      const obj = new THREE.Mesh(g, mats);
      obj.matrixAutoUpdate = false;
      obj.matrix.fromArray(fb.matrix);
      obj.matrixWorldNeedsUpdate = true;
      obj.userData.fb = fb;
      this.root.add(obj);
      this.meshes.push({ obj, fb });
    }
  }

  private override(slot: string, fb: FlexbodyMsg): string {
    for (const [from, to] of fb.materialOverride) if (from === slot) return to;
    return slot;
  }

  setMaterials(defs: Record<string, MaterialMsg | null>): void {
    this.materialDefs = { ...this.materialDefs, ...defs };
    // swap placeholder materials for real ones
    for (const { obj, fb } of this.meshes) {
      const slots = obj.geometry.userData.slots as string[];
      obj.material = slots.map((slot) => this.materialFor(this.override(slot, fb)));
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
    const transparent = !!def && (def.translucent || color.w < 0.999);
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
      },
      transparent,
      depthWrite: !transparent,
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

  updateVisibility(isHidden: (partPath: string) => boolean, show: boolean, showUnbound: boolean): void {
    for (const { obj, fb } of this.meshes) obj.visible = show && !isHidden(fb.partPath) && (fb.shownInGame || showUnbound);
    for (const o of this.overlays) o.visible = (o.parent as THREE.Mesh).visible;
  }

  private clearOverlays(): void {
    for (const o of this.overlays) {
      o.parent?.remove(o);
      (o.material as THREE.Material).dispose();
    }
    this.overlays.length = 0;
  }

  setSelected(partPath: string | undefined): void {
    this.clearOverlays();
    if (partPath === undefined) return;
    for (const { obj, fb } of this.meshes) {
      if (fb.partPath !== partPath) continue;
      const o = new THREE.Mesh(
        obj.geometry,
        new THREE.MeshBasicMaterial({ color: 0xffd24a, wireframe: true, transparent: true, opacity: 0.35, depthWrite: false }),
      );
      obj.add(o);
      o.visible = obj.visible;
      this.overlays.push(o);
    }
  }

  pickables(): THREE.Object3D[] {
    return this.meshes.filter((m) => m.obj.visible).map((m) => m.obj);
  }

  bounds(): THREE.Box3 | undefined {
    if (!this.meshes.length) return undefined;
    const box = new THREE.Box3();
    for (const { obj } of this.meshes) if (obj.visible) box.expandByObject(obj);
    return box.isEmpty() ? undefined : box;
  }
}
