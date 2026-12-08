// Flexbody + prop meshes and light gizmos in the webview: geometry per mesh key, one unlit material
// per slot, compressed textures, and per-PBR-layer inspection views.
import * as THREE from 'three';
import { fitAffine } from '../skin/mirror';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { makeTexture, textureCaps } from './textures';
import type { SkinTextures } from './skinEdit';
import { RELIEF_GLSL } from './reliefGlsl';
import type {
  FlexbodyMsg,
  LayerKind,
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
  /** Index into VehicleLoadedMsg.flexbodies (flexbody) or .props (prop, light). */
  index: number;
  mesh: string;
  func?: string;
  partPath: string;
  src?: SrcRef;
  shownInGame: boolean;
  materialOverride: Array<[string, string]>;
}

/** What the viewer shows on meshes. */
export type ViewLayer = 'full' | LayerKind | 'uv' | 'lit';
export const VIEW_LAYERS: ViewLayer[] = ['full', 'baseColor', 'normal', 'roughness', 'metallic', 'ao', 'opacity', 'emissive', 'uv', 'lit'];
const LAYER_INDEX: Record<ViewLayer, number> = { full: 0, baseColor: 1, normal: 2, roughness: 3, metallic: 4, ao: 5, opacity: 6, emissive: 7, uv: 8, lit: 9 };
/** maps the lit preview needs */
const LIT_VIEW_LAYERS: LayerKind[] = ['baseColor', 'opacity', 'roughness', 'metallic', 'ao', 'emissive'];

/** texture uniform per material layer, and whether it holds colour (sRGB) or data */
const LAYER_TEX: Record<LayerKind, { uniform: string; srgb: boolean }> = {
  baseColor: { uniform: 'map', srgb: true },
  normal: { uniform: 'normalMap', srgb: false },
  roughness: { uniform: 'roughnessMap', srgb: false },
  metallic: { uniform: 'metallicMap', srgb: false },
  ao: { uniform: 'aoMap', srgb: false },
  opacity: { uniform: 'opacityMap', srgb: false },
  emissive: { uniform: 'emissiveMap', srgb: true },
};
/** stage-1 (layer 2) texture uniforms; only these channels are composited */
const LAYER2_TEX: Partial<Record<LayerKind, { uniform: string; srgb: boolean }>> = {
  baseColor: { uniform: 'map2', srgb: true },
  opacity: { uniform: 'opacityMap2', srgb: false },
  roughness: { uniform: 'roughnessMap2', srgb: false },
  metallic: { uniform: 'metallicMap2', srgb: false },
};
/** layers the full view needs */
const FULL_VIEW_LAYERS: LayerKind[] = ['baseColor', 'opacity'];

const VERT = /* glsl */ `
attribute vec2 uvB;
varying vec2 vUv;
varying vec2 vUvB;
varying vec3 vNormal;
varying vec3 vViewPos;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
void main() {
  vUv = uv;
  vUvB = uvB;
  vNormal = normalMatrix * normal;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
uniform sampler2D map; uniform float hasMap; uniform float mapUV;
uniform sampler2D normalMap; uniform float hasNormalMap; uniform float normalMapUV;
uniform sampler2D roughnessMap; uniform float hasRoughnessMap; uniform float roughnessMapUV;
uniform sampler2D metallicMap; uniform float hasMetallicMap; uniform float metallicMapUV;
uniform sampler2D aoMap; uniform float hasAoMap; uniform float aoMapUV;
uniform sampler2D opacityMap; uniform float hasOpacityMap; uniform float opacityMapUV;
uniform sampler2D emissiveMap; uniform float hasEmissiveMap; uniform float emissiveMapUV;
// stage 1 of layered materials (skin livery)
uniform float hasLayer2;
uniform sampler2D map2; uniform float hasMap2; uniform float map2UV;
uniform sampler2D opacityMap2; uniform float hasOpacityMap2; uniform float opacityMap2UV;
uniform sampler2D roughnessMap2; uniform float hasRoughnessMap2; uniform float roughnessMap2UV;
uniform sampler2D metallicMap2; uniform float hasMetallicMap2; uniform float metallicMap2UV;
uniform vec4 color2;
uniform float roughness2Factor;
uniform float metallic2Factor;
uniform vec4 color;
uniform float roughnessFactor;
uniform float metallicFactor;
uniform vec3 emissiveFactor;
uniform float cutoff;
uniform float opaque;
uniform float layer;
uniform float fade;
// lit preview: pre-blurred environment (PMREM cube, mip = roughness), clear coat per stage
uniform samplerCube envMap;
uniform float envMaxLod;
uniform float exposure;
uniform float clearCoat;
uniform float clearCoatRough;
uniform float clearCoat2;
uniform float clearCoatRough2;
varying vec2 vUv;
varying vec2 vUvB;
varying vec3 vNormal;
varying vec3 vViewPos;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;

// split-sum environment BRDF (Karis' mobile approximation)
vec2 envBRDF(float NoV, float r) {
  const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 rr = r * c0 + c1;
  float a004 = min(rr.x * rr.x, exp2(-9.28 * NoV)) * rr.x + rr.y;
  return vec2(-1.04, 1.04) * a004 + rr.zw;
}
vec3 envAt(vec3 dir, float r) {
  float rc = clamp(r, 0.0, 1.0);
  return textureLod(envMap, dir, envMaxLod * rc * (2.0 - rc)).rgb;
}
vec3 acesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec2 uvSet(float s) { return s > 0.5 ? vUvB : vUv; }

// skin editor: the stage-1 maps are the editor's layers (premultiplied, raw sRGB) over a background uniform
uniform float skinEdit;
uniform vec3 skinBg;
uniform vec2 skinBgMR;
// skin editor relief: heights on the skin UV, turned into a normal here (x = +u, y = +v down the image), added
// over the skin stage
${RELIEF_GLSL}
uniform float hasSkinRelief;
vec3 skinReliefNormal(vec3 N, float a2) {
  if (skinEdit < 0.5 || hasSkinRelief < 0.5 || a2 <= 0.0) return N;
  vec3 t = reliefNormal(vUvB);
  // the tangent frame of the skin UV from screen derivatives (no tangents on the meshes)
  vec3 dp1 = dFdx(vWorldPos);
  vec3 dp2 = dFdy(vWorldPos);
  vec2 duv1 = dFdx(vUvB);
  vec2 duv2 = dFdy(vUvB);
  vec3 dp2perp = cross(dp2, N);
  vec3 dp1perp = cross(N, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float im = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-30));
  vec3 Nr = normalize(T * im * t.x + B * im * t.y + N * t.z);
  return normalize(mix(N, Nr, a2));
}
vec4 stage2Color() {
  if (skinEdit > 0.5) {
    vec4 t = texture2D(map2, uvSet(map2UV));
    return vec4(sRGBTransferEOTF(vec4(skinBg * (1.0 - t.a) + t.rgb, 1.0)).rgb, 1.0);
  }
  vec4 b2 = color2;
  if (hasMap2 > 0.5) b2 *= texture2D(map2, uvSet(map2UV));
  return b2;
}
float stage2Rough() {
  if (skinEdit > 0.5) { vec4 t = texture2D(roughnessMap2, uvSet(roughnessMap2UV)); return skinBgMR.y * (1.0 - t.a) + t.r; }
  return roughness2Factor * (hasRoughnessMap2 > 0.5 ? texture2D(roughnessMap2, uvSet(roughnessMap2UV)).r : 1.0);
}
float stage2Metal() {
  if (skinEdit > 0.5) { vec4 t = texture2D(metallicMap2, uvSet(metallicMap2UV)); return skinBgMR.x * (1.0 - t.a) + t.r; }
  return metallic2Factor * (hasMetallicMap2 > 0.5 ? texture2D(metallicMap2, uvSet(metallicMap2UV)).r : 1.0);
}

// diagonal hatch = "no map for this layer, showing the factor"
vec3 noMap(vec3 c) {
  float h = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 10.0));
  return mix(c, vec3(0.55, 0.15, 0.55), h * 0.45);
}

void shade() {
  vec3 n = normalize(vNormal);
  float facing = abs(dot(n, normalize(-vViewPos)));

  if (layer > 7.5 && layer < 8.5) {
    // UV checker: 8x8 tiles per UV unit, red tint outside 0..1 (tiling), colour ramp shows orientation
    vec2 c = floor(vUv * 8.0);
    float k = mod(c.x + c.y, 2.0);
    vec3 col = mix(vec3(0.18), vec3(0.9), k);
    col = mix(col, vec3(fract(vUv), 0.2), 0.35);
    if (vUv.x < 0.0 || vUv.x > 1.0 || vUv.y < 0.0 || vUv.y > 1.0) col *= vec3(1.0, 0.45, 0.45);
    gl_FragColor = vec4(col * (0.8 + 0.2 * facing), 1.0);
    return;
  }

  vec4 base = color;
  if (hasMap > 0.5) base *= texture2D(map, uvSet(mapUV));
  float opacity = base.a;
  if (hasOpacityMap > 0.5) opacity *= texture2D(opacityMap, uvSet(opacityMapUV)).r;
  if ((layer < 0.5 || layer > 8.5) && opacity < cutoff) discard; // alpha test only in the full and lit views

  // layered material: stage 1 over stage 0 by its alpha x opacity mask
  float a2 = 0.0;
  vec3 base2 = vec3(0.0);
  if (hasLayer2 > 0.5) {
    vec4 b2 = stage2Color();
    a2 = b2.a;
    if (hasOpacityMap2 > 0.5) a2 *= texture2D(opacityMap2, uvSet(opacityMap2UV)).r;
    base2 = b2.rgb;
  }
  vec3 albedo = mix(base.rgb, base2, a2);

  if (layer > 8.5) {
    // lit preview: image-based PBR (diffuse + specular from the environment), clear coat on top, ACES
    float r1 = roughnessFactor * (hasRoughnessMap > 0.5 ? texture2D(roughnessMap, uvSet(roughnessMapUV)).r : 1.0);
    float r2 = stage2Rough();
    float rough = clamp(mix(r1, r2, a2), 0.03, 1.0);
    float m1 = metallicFactor * (hasMetallicMap > 0.5 ? texture2D(metallicMap, uvSet(metallicMapUV)).r : 1.0);
    float m2 = stage2Metal();
    float metal = clamp(mix(m1, m2, a2), 0.0, 1.0);
    float ao = hasAoMap > 0.5 ? texture2D(aoMap, uvSet(aoMapUV)).r : 1.0;
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    if (dot(N, V) < 0.0) N = -N; // everything is double-sided
    N = skinReliefNormal(N, a2);
    float NoV = max(dot(N, V), 1e-4);
    vec3 R = reflect(-V, N);
    vec3 F0 = mix(vec3(0.04), albedo, metal);
    vec2 ab = envBRDF(NoV, rough);
    vec3 col = albedo * (1.0 - metal) * envAt(N, 1.0) + envAt(R, rough) * (F0 * ab.x + ab.y);
    col *= ao;
    float cc = mix(clearCoat, clearCoat2, a2);
    if (cc > 0.0) {
      float ccr = clamp(mix(clearCoatRough, clearCoatRough2, a2), 0.03, 1.0);
      float Fc = (0.04 + 0.96 * pow(1.0 - NoV, 5.0)) * cc;
      col = col * (1.0 - Fc) + envAt(R, ccr) * Fc;
    }
    vec3 e = emissiveFactor;
    if (hasEmissiveMap > 0.5) e *= texture2D(emissiveMap, uvSet(emissiveMapUV)).rgb;
    col += e;
    float outA = opaque > 0.5 ? 1.0 : opacity;
    gl_FragColor = linearToOutputTexel(vec4(acesFilm(col * exposure), outA));
    return;
  }

  if (layer < 0.5) {
    // full view: base colour, unlit with a cheap view-angle term
    float outA = opaque > 0.5 ? 1.0 : opacity;
    gl_FragColor = linearToOutputTexel(vec4(albedo * (0.55 + 0.45 * facing), outA));
    return;
  }

  float shape = 0.85 + 0.15 * facing; // a hint of shape, keeps values readable
  if (layer < 1.5) {
    vec3 c = (hasMap > 0.5 || hasMap2 > 0.5) ? albedo : noMap(albedo);
    gl_FragColor = linearToOutputTexel(vec4(c * shape, 1.0));
    return;
  }
  if (layer < 6.5 && layer > 5.5) {
    vec3 c = vec3(opacity);
    gl_FragColor = vec4((hasOpacityMap > 0.5 ? c : noMap(c)) * shape, 1.0);
    return;
  }
  if (layer < 2.5) {
    // normal map: tangent-space; BC5 stores only RG, so Z is rebuilt
    vec3 c = vec3(0.5, 0.5, 1.0);
    if (hasNormalMap > 0.5) {
      vec2 rg = texture2D(normalMap, uvSet(normalMapUV)).rg * 2.0 - 1.0;
      c = vec3(rg, sqrt(max(0.0, 1.0 - dot(rg, rg)))) * 0.5 + 0.5;
      gl_FragColor = vec4(c * shape, 1.0);
    } else gl_FragColor = vec4(noMap(c) * shape, 1.0);
    return;
  }
  if (layer < 3.5) {
    float v = roughnessFactor * (hasRoughnessMap > 0.5 ? texture2D(roughnessMap, uvSet(roughnessMapUV)).r : 1.0);
    float v2 = stage2Rough();
    v = mix(v, v2, a2);
    bool any = hasRoughnessMap > 0.5 || hasRoughnessMap2 > 0.5;
    gl_FragColor = vec4((any ? vec3(v) : noMap(vec3(v))) * shape, 1.0);
    return;
  }
  if (layer < 4.5) {
    float v = metallicFactor * (hasMetallicMap > 0.5 ? texture2D(metallicMap, uvSet(metallicMapUV)).r : 1.0);
    float v2 = stage2Metal();
    v = mix(v, v2, a2);
    bool any = hasMetallicMap > 0.5 || hasMetallicMap2 > 0.5;
    gl_FragColor = vec4((any ? vec3(v) : noMap(vec3(v))) * shape, 1.0);
    return;
  }
  if (layer < 5.5) {
    float v = hasAoMap > 0.5 ? texture2D(aoMap, uvSet(aoMapUV)).r : 1.0;
    gl_FragColor = vec4((hasAoMap > 0.5 ? vec3(v) : noMap(vec3(v))) * shape, 1.0);
    return;
  }
  // emissive
  vec3 e = emissiveFactor;
  if (hasEmissiveMap > 0.5) e *= texture2D(emissiveMap, uvSet(emissiveMapUV)).rgb;
  e = clamp(e, 0.0, 1.0);
  gl_FragColor = linearToOutputTexel(vec4(hasEmissiveMap > 0.5 ? e : noMap(e), 1.0));
}

// fade < 1: the edit-mode focus part, drawn see-through
void main() {
  shade();
  gl_FragColor.a *= fade;
}`;

/** Edit-mode context meshes: untextured x-ray ghost, stronger at silhouettes so shapes stay readable. */
const GHOST_FRAG = /* glsl */ `
uniform float opacity;
uniform vec3 color;
varying vec3 vNormal;
varying vec3 vViewPos;
void main() {
  float f = 1.0 - abs(dot(normalize(vNormal), normalize(-vViewPos)));
  gl_FragColor = vec4(color * (0.55 + 0.45 * f), opacity * (0.3 + 0.7 * f * f));
}`;

/** Skin stage uniforms the skin editor replaces with its live canvases. */
const SKIN_UNIFORMS = ['map2', 'metallicMap2', 'roughnessMap2'] as const;
/** A skin material: a layered material whose stage 1 colour is on UV set 2 (the skin UV). */
export const isSkinMaterial = (def: MaterialMsg | null | undefined): boolean => (def?.layer2?.uv.baseColor ?? 0) === 1;

/** One skin-material triangle group of a mesh: where the skin shows, and the mask that limits it. */
/** Skin mirror: a spot this far off every part on the skin (UV, 0..1 of the image) still counts as on the car. */
export const MIRROR_REACH = 0.05;
/** Skin mirror: cells per side of its UV grid. */
const MIRROR_GRID = 128;
/** Skin mirror: vertices of a piece mirrored through the car to place it (evenly picked). */
const MIRROR_SAMPLES = 300;

/**
 * Where a piece of the skin sheet lands on the other side of the car: q = M p + t (UV, M row by row), the part
 * it lands on and the one it is on, and how well that one placement fits the piece (rms, UV); or why not.
 */
export type PiecePlacement = { M: [[number, number], [number, number]]; t: [number, number]; part: string; from: string; rms: number } | { error: string };

export interface SkinPart {
  geometry: THREE.BufferGeometry;
  start: number;
  count: number;
  material: string;
  /** the mesh (flexbody / prop) it belongs to */
  mesh: string;
  /** stage-1 opacity map (the skin mask) */
  mask?: string;
  /** UV set the mask is read with (0 = the mesh's normal UV, 1 = the skin UV) */
  maskUV: number;
}

/** Edit-mode tier of a mesh (docs/editor-spec.md section 2). */
export type MeshTier = 'cursor' | 'focus' | 'context';

type Send = (m: WebviewToHost) => void;

interface TexSlot {
  material: THREE.ShaderMaterial;
  uniform: string;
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

/** What is under the cursor on a mesh: its material slot and (in a layer view) the map shown. */
export interface MaterialInfo {
  slot: string;
  def: MaterialMsg | null;
  /** the material actually used after overrides */
  name: string;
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
  /** "slot|layer" already requested */
  private readonly requested = new Set<string>();
  private readonly overlays: THREE.Object3D[] = [];
  readonly caps: Set<string>;
  private readonly warned = new Set<string>();
  private readonly fallback: THREE.ShaderMaterial;
  private readonly lightGeo = new THREE.SphereGeometry(0.02, 12, 8);
  private layer: ViewLayer = 'full';
  /** Paint override (linear RGB); undefined = the .pc paint */
  private paint: [number, number, number] | undefined;
  /** Edit mode: tier per instance; undefined = normal view. */
  private tierOf: ((inst: Instance) => MeshTier) | undefined;
  private readonly fade: THREE.IUniform<number> = { value: 0.6 };
  private readonly ghost: THREE.ShaderMaterial;
  /** ghost of the part that owns the clicked foreign node */
  private readonly ghostHi: THREE.ShaderMaterial;
  private hiPart: string | undefined;
  /** slot material -> see-through variant sharing its uniforms (textures arriving later show up in both) */
  private readonly fadeVariants = new Map<THREE.Material, THREE.ShaderMaterial>();
  private readonly cursorOverlays: THREE.Object3D[] = [];
  /** Skin editor: live canvases replacing the skin stage of every skin material (undefined = the files) */
  private skinOverride: SkinTextures | undefined;
  /** Per slot, the skin material to use in the skin editor when the config has no skin (from the host). */
  private skinTemplates: Record<string, MaterialMsg> = {};
  /** Lit preview environment: a studio room, pre-blurred per roughness (PMREM) */
  private env: THREE.Texture | undefined;
  private envMaxLod = 0;

  constructor(
    parent: THREE.Object3D,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly send: Send,
  ) {
    parent.add(this.root);
    this.caps = textureCaps(renderer);
    this.send({ type: 'capabilities', compressed: [...this.caps] });
    this.fallback = this.makeMaterial(null);
    this.ghost = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: GHOST_FRAG,
      uniforms: { opacity: { value: 0.15 }, color: { value: new THREE.Color(0.78, 0.8, 0.85) } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.ghostHi = this.ghost.clone();
    this.ghostHi.uniforms.opacity!.value = 0.55;
    this.ghostHi.uniforms.color!.value = new THREE.Color(1, 0.31, 0.85);
  }

  /** Edit mode: tint the ghost of one other part (where a clicked node is defined). */
  setGhostHighlight(partPath: string | undefined): void {
    if (partPath === this.hiPart) return;
    this.hiPart = partPath;
    for (const { obj, inst } of this.objects) if (obj.userData.tier === 'context') this.applyTier(obj, inst);
  }

  /** Counts for the HUD. */
  counts(): { flexbodies: number; props: number; lights: number } {
    const c = { flexbodies: 0, props: 0, lights: 0 };
    for (const { inst } of this.objects) c[inst.kind === 'flexbody' ? 'flexbodies' : inst.kind === 'prop' ? 'props' : 'lights']++;
    return c;
  }

  /** Light markers on screen (tests: none in the skin editor). */
  lightsShown(): number {
    return this.objects.filter(({ obj, inst }) => inst.kind === 'light' && obj.visible).length;
  }

  clear(): void {
    for (const { obj } of this.objects) this.root.remove(obj);
    this.objects.length = 0;
    for (const g of this.geometries.values()) g.dispose();
    this.geometries.clear();
    for (const m of this.materials.values()) m.dispose();
    this.materials.clear();
    for (const m of this.fadeVariants.values()) m.dispose();
    this.fadeVariants.clear();
    this.clearCursorOverlays();
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    this.pendingTex.clear();
    this.requested.clear();
    this.materialDefs = {};
    this.skinTemplates = {};
    this.clearOverlays();
  }

  setVehicle(data: VehicleLoadedMsg): void {
    this.clear();
    this.layout(data);
  }

  /**
   * Live structure update: place the instances again (flexbody matrices, prop poses, lights) from
   * geometry, materials and textures already loaded. Nothing is requested from the host.
   */
  relayout(data: VehicleLoadedMsg): void {
    for (const { obj } of this.objects) this.root.remove(obj);
    this.objects.length = 0;
    this.clearOverlays();
    this.clearCursorOverlays();
    this.layout(data);
    for (const p of this.pending) {
      const g = this.geometries.get(p.meshKey);
      if (g) this.instantiate(p, g);
    }
  }

  private layout(data: VehicleLoadedMsg): void {
    this.paints = data.paints;
    this.pending = [];
    data.flexbodies.forEach((fb, i) => {
      if (fb.meshKey) this.pending.push({ inst: flexInst(fb, i), meshKey: fb.meshKey, matrix: fb.matrix });
    });
    data.props.forEach((p, i) => {
      if (p.light) this.addLight(p, i);
      else if (p.meshKey) this.pending.push({ inst: propInst(p, i), meshKey: p.meshKey, targetPos: p.targetPos, targetRot: p.targetRot });
    });
  }

  /** Light props: a small sphere, plus a cone along the light direction for spotlights. */
  private addLight(p: PropMsg, index: number): void {
    const l = p.light!;
    const pos = p.targetPos ?? [0, 0, 0];
    const color = new THREE.Color(l.color[0], l.color[1], l.color[2]);
    const group = new THREE.Group();
    group.position.set(pos[0], pos[1], pos[2]);
    const sphere = new THREE.Mesh(this.lightGeo, new THREE.MeshBasicMaterial({ color }));
    group.add(sphere);
    if (l.kind === 'spot') {
      const len = Math.min(Math.max(l.range * 0.04, 0.15), 0.5);
      const radius = len * Math.tan(((Math.min(l.outerAngle, 170) / 2) * Math.PI) / 180);
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(radius, len, 16, 1, true),
        new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.45, depthWrite: false }),
      );
      // ConeGeometry points its apex to +Y; flip so the apex sits on the light and it opens along dir
      cone.geometry.translate(0, -len / 2, 0);
      cone.geometry.rotateX(Math.PI);
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...l.dir).normalize());
      cone.userData.lightCone = true;
      group.add(cone);
    }
    const inst: Instance = { kind: 'light', index, mesh: p.mesh, func: p.func, partPath: p.partPath, src: p.src, shownInGame: true, materialOverride: [] };
    sphere.userData.inst = inst;
    group.userData.inst = inst;
    this.root.add(group);
    this.objects.push({ obj: group, inst });
  }

  addMesh(m: MeshDataMsg): void {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
    // second UV set (layered skins sample liveries with it); falls back to the first set
    g.setAttribute('uvB', new THREE.BufferAttribute(m.uvs2.length === m.uvs.length ? m.uvs2 : m.uvs, 2));
    g.setIndex(new THREE.BufferAttribute(m.indices, 1));
    if (m.normals.length === m.positions.length) g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
    else g.computeVertexNormals();
    m.groups.forEach((grp, i) => g.addGroup(grp.start, grp.count, i));
    g.userData.slots = m.groups.map((grp) => grp.material);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    // kept for relayout (prop placement needs the object's origin and node chain)
    g.userData.origin = m.origin;
    g.userData.nodeMatrix = m.nodeMatrix;
    this.geometries.set(m.key, g);
    for (const p of this.pending) if (p.meshKey === m.key) this.instantiate(p, g);
  }

  private instantiate(p: Pending, g: THREE.BufferGeometry): void {
    const mats = (g.userData.slots as string[]).map((slot) => this.materialFor(this.slotKey(slot, p.inst)));
    const obj = new THREE.Mesh(g, mats);
    obj.matrixAutoUpdate = false;
    obj.matrix.copy(placementMatrix(p, g.userData as Pick<MeshDataMsg, 'origin' | 'nodeMatrix'>));
    obj.matrixWorldNeedsUpdate = true;
    obj.userData.inst = p.inst;
    this.root.add(obj);
    this.objects.push({ obj, inst: p.inst });
    this.applyTier(obj, p.inst);
  }

  setMaterials(defs: Record<string, MaterialMsg | null>, skinTemplates?: Record<string, MaterialMsg>): void {
    this.materialDefs = { ...this.materialDefs, ...defs };
    if (skinTemplates) {
      this.skinTemplates = { ...this.skinTemplates, ...skinTemplates };
      for (const [slot, def] of Object.entries(skinTemplates)) this.materialDefs[templateKey(slot)] = def;
    }
    for (const { obj, inst } of this.objects) {
      if (!(obj instanceof THREE.Mesh) || inst.kind === 'light') continue;
      this.applyTier(obj, inst);
    }
  }

  /**
   * Edit mode: draw context meshes as ghosts and the focus part see-through (docs/editor-spec.md section 2).
   * `tierOf` undefined = back to the normal view.
   */
  setTiers(tierOf: ((inst: Instance) => MeshTier) | undefined, focusOpacity = 0.6, contextOpacity = 0.15): void {
    this.tierOf = tierOf;
    this.fade.value = focusOpacity;
    this.ghost.uniforms.opacity!.value = contextOpacity;
    this.clearCursorOverlays();
    for (const { obj, inst } of this.objects) this.applyTier(obj, inst);
  }

  /** Change the opacities without rebuilding (slider drags). */
  setTierOpacity(focusOpacity: number, contextOpacity: number): void {
    const wasOpaque = this.fade.value >= 0.999;
    this.fade.value = focusOpacity;
    this.ghost.uniforms.opacity!.value = contextOpacity;
    // switching between an opaque and a see-through focus swaps materials
    if (wasOpaque !== focusOpacity >= 0.999) for (const { obj, inst } of this.objects) this.applyTier(obj, inst);
  }

  /** Edit-mode tier counts (for tests). */
  tierCounts(): Record<MeshTier, number> {
    const c: Record<MeshTier, number> = { cursor: 0, focus: 0, context: 0 };
    if (this.tierOf) for (const { inst } of this.objects) c[this.tierOf(inst)]++;
    return c;
  }

  /** Normal materials, ghost (context) or see-through variants (focus) for one object. */
  private applyTier(obj: THREE.Object3D, inst: Instance): void {
    const tier = this.tierOf?.(inst);
    obj.renderOrder = tier && tier !== 'context' ? 1 : 0;
    obj.userData.tier = tier;
    if (inst.kind === 'light' || !(obj instanceof THREE.Mesh)) return;
    const slots = obj.geometry.userData.slots as string[];
    const base = slots.map((slot) => this.materialFor(this.slotKey(slot, inst)));
    if (tier === 'context') obj.material = inst.partPath === this.hiPart ? this.ghostHi : this.ghost;
    else if (tier && this.fade.value < 0.999) obj.material = base.map((m) => this.fadeVariant(m));
    else obj.material = base;
    if (tier === 'cursor' && !obj.children.some((c) => c.userData.cursorOverlay)) {
      const o = new THREE.Mesh(
        obj.geometry,
        new THREE.MeshBasicMaterial({ color: 0xffe14a, wireframe: true, transparent: true, opacity: 0.5, depthWrite: false }),
      );
      o.userData.cursorOverlay = true;
      o.renderOrder = 2;
      obj.add(o);
      this.cursorOverlays.push(o);
    }
  }

  private fadeVariant(m: THREE.ShaderMaterial): THREE.ShaderMaterial {
    let v = this.fadeVariants.get(m);
    if (v) return v;
    v = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      // the original's uniform objects, except fade
      uniforms: { ...m.uniforms, fade: this.fade },
      transparent: true,
      depthWrite: false,
      polygonOffset: m.polygonOffset,
      polygonOffsetFactor: m.polygonOffsetFactor,
      polygonOffsetUnits: m.polygonOffsetUnits,
      side: THREE.DoubleSide,
    });
    v.userData = m.userData;
    this.fadeVariants.set(m, v);
    return v;
  }

  private clearCursorOverlays(): void {
    for (const o of this.cursorOverlays) {
      o.parent?.remove(o);
      if (o instanceof THREE.Mesh) (o.material as THREE.Material).dispose();
    }
    this.cursorOverlays.length = 0;
  }

  /** Bounding box (BeamNG space) of the visible instances matching `pred`. */
  boxOf(pred: (inst: Instance) => boolean): THREE.Box3 {
    const box = new THREE.Box3();
    for (const { obj, inst } of this.objects) {
      if (!obj.visible || !pred(inst)) continue;
      if (obj instanceof THREE.Mesh && obj.geometry.boundingBox) box.union(obj.geometry.boundingBox.clone().applyMatrix4(obj.matrix));
      else box.expandByPoint(obj.position);
    }
    return box;
  }

  /** Switch the inspection layer; requests that layer's textures for every material on demand. */
  setLayer(layer: ViewLayer): void {
    this.layer = layer;
    for (const [slot, m] of this.materials) {
      m.uniforms.layer!.value = LAYER_INDEX[layer];
      // layer views are opaque inspections: no blending, so nothing depends on draw order
      const blended = (layer === 'full' || layer === 'lit') && (m.userData.blended as boolean);
      m.transparent = blended;
      m.depthWrite = !blended || (m.userData.zWrite as boolean);
      m.needsUpdate = true;
      this.requestLayer(slot, m, layer);
    }
  }

  /** Set the paint (linear RGB) for paint-taking materials; undefined = back to the .pc paint. */
  setPaint(rgb: [number, number, number] | undefined): void {
    this.paint = rgb;
    for (const m of this.materials.values()) {
      const def = m.userData.def as MaterialMsg | null;
      if (!def?.usesPaint) continue;
      const f = def.baseColorFactor;
      const p = rgb ?? this.paints[0]?.baseColor ?? [1, 1, 1];
      (m.uniforms.color!.value as THREE.Vector4).set(f[0] * p[0], f[1] * p[1], f[2] * p[2], f[3]);
    }
  }

  /** The .pc's first paint (linear RGB), if any. */
  pcPaint(): [number, number, number] | undefined {
    const p = this.paints[0]?.baseColor;
    return p ? [p[0], p[1], p[2]] : undefined;
  }

  /**
   * Skin editor: draw the skin stage of every skin material from the given live textures (all on UV set 2,
   * absolute values, factors 1), or put the material's own maps back (undefined).
   */
  setSkinOverride(o: SkinTextures | undefined): void {
    this.skinOverride = o;
    for (const m of this.materials.values()) this.applySkin(m);
    // slots with a skin template switch to it (and back)
    if (Object.keys(this.skinTemplates).length) for (const { obj, inst } of this.objects) this.applyTier(obj, inst);
  }

  /** Slots that use a skin template right now (the config has no skin; for the HUD and tests). */
  skinTemplateNames(): string[] {
    return this.skinOverride ? [...new Set(Object.values(this.skinTemplates).map((d) => d.name))].sort() : [];
  }

  /**
   * The material key a mesh slot draws with: its jbeam override, and in the skin editor the slot's skin
   * template when the config has no skin for it.
   */
  private slotKey(slot: string, inst: Instance): string {
    const name = override(slot, inst);
    if (this.skinOverride && this.skinTemplates[name] && !isSkinMaterial(this.materialDefs[name])) return templateKey(name);
    return name;
  }

  private applySkin(m: THREE.ShaderMaterial): void {
    if (!isSkinMaterial(m.userData.def as MaterialMsg | null)) return;
    const u = m.uniforms;
    const keys = ['map2', 'hasMap2', 'map2UV', 'metallicMap2', 'hasMetallicMap2', 'metallicMap2UV', 'roughnessMap2', 'hasRoughnessMap2', 'roughnessMap2UV', 'metallic2Factor', 'roughness2Factor'];
    let saved = m.userData.skinSaved as Record<string, unknown> | undefined;
    if (this.skinOverride) {
      if (!saved) {
        saved = {};
        for (const k of keys) saved[k] = u[k]!.value;
        saved.color2 = (u.color2!.value as THREE.Vector4).clone();
        m.userData.skinSaved = saved;
      }
      const o = this.skinOverride;
      Object.assign(u.map2!, { value: o.color });
      Object.assign(u.metallicMap2!, { value: o.metallic });
      Object.assign(u.roughnessMap2!, { value: o.roughness });
      for (const k of ['hasMap2', 'hasMetallicMap2', 'hasRoughnessMap2', 'map2UV', 'metallicMap2UV', 'roughnessMap2UV', 'metallic2Factor', 'roughness2Factor']) u[k]!.value = 1;
      (u.color2!.value as THREE.Vector4).set(1, 1, 1, 1);
      // shared vectors: a background change reaches every material without touching them
      u.skinEdit!.value = 1;
      u.skinBg!.value = o.bg;
      u.skinBgMR!.value = o.bgMR;
      // the relief (shared: the editor switches it on and off for every material at once)
      u.reliefTex!.value = o.relief;
      u.hasSkinRelief = o.hasRelief;
      u.reliefK = o.reliefK;
    } else if (saved) {
      for (const k of keys) u[k]!.value = saved[k];
      u.skinEdit!.value = 0;
      u.reliefTex!.value = null;
      u.hasSkinRelief = { value: 0 };
      (u.color2!.value as THREE.Vector4).copy(saved.color2 as THREE.Vector4);
      delete m.userData.skinSaved;
    }
  }

  /**
   * Skin materials on the car, the files their skin stage uses, the skin UV layout (line pairs in UV set 2),
   * and every skin-material triangle group (for baking the skin mask into skin-UV space: the mask uses the
   * mesh's own UV set, usually set 1, not the skin UV).
   */
  /**
   * Meshes the skin editor ignores (stray UV bits the user hid): left out of the layout, the mask coverage, the
   * mirror pieces, the skin-point lookups and on-car picks. The car still draws them.
   */
  private skinIgnored: ReadonlySet<string> = new Set();
  setSkinIgnored(names: ReadonlySet<string>): void {
    this.skinIgnored = new Set(names);
  }
  /** Whether a raycast hit is on a mesh the skin editor ignores. */
  skinIgnores(obj: THREE.Object3D): boolean {
    const inst = obj.userData.inst as Instance | undefined;
    return !!inst && this.skinIgnored.has(inst.mesh);
  }

  /**
   * Skin materials, the skin UV layout and the coverage parts. Ignored meshes (setSkinIgnored) are left out
   * and listed in `hiddenFound` (the car itself still draws them).
   * `tris`: each shown mesh's skin-UV triangles (u,v × 3 per triangle), for picking a mesh on the flat skin.
   */
  skinInfo(): {
    materials: string[];
    colorMap?: string;
    layout: Float32Array;
    parts: SkinPart[];
    tris: Map<string, Float32Array>;
    hiddenFound: string[];
  } {
    const materials = new Set<string>();
    let colorMap: string | undefined;
    const parts: SkinPart[] = [];
    const seen = new Set<string>();
    const lines: number[] = [];
    const tris = new Map<string, number[]>();
    const hiddenFound = new Set<string>();
    for (const { obj, inst } of this.objects) {
      if (!(obj instanceof THREE.Mesh) || inst.kind === 'light') continue;
      const g = obj.geometry as THREE.BufferGeometry;
      const slots = g.userData.slots as string[] | undefined;
      const uvB = g.getAttribute('uvB') as THREE.BufferAttribute | undefined;
      const index = g.getIndex();
      if (!slots || !uvB || !index) continue;
      g.groups.forEach((grp, gi) => {
        const name = this.slotKey(slots[grp.materialIndex ?? gi] ?? '', inst);
        const def = this.materialDefs[name];
        if (!isSkinMaterial(def)) return;
        materials.add(def!.name);
        colorMap ??= def!.layer2!.maps.baseColor;
        if (this.skinIgnored.has(inst.mesh)) {
          hiddenFound.add(inst.mesh);
          return;
        }
        const key = `${g.uuid}|${gi}`;
        if (seen.has(key)) return;
        seen.add(key);
        parts.push({ geometry: g, start: grp.start, count: grp.count, material: def!.name, mesh: inst.mesh, mask: def!.layer2!.maps.opacity, maskUV: def!.layer2!.uv.opacity ?? 0 });
        let t = tris.get(inst.mesh);
        if (!t) tris.set(inst.mesh, (t = []));
        for (let i = grp.start; i + 2 < grp.start + grp.count; i += 3) {
          const a = index.getX(i);
          const b = index.getX(i + 1);
          const c = index.getX(i + 2);
          for (const [p, q] of [[a, b], [b, c], [c, a]] as const) lines.push(uvB.getX(p), uvB.getY(p), uvB.getX(q), uvB.getY(q));
          t.push(uvB.getX(a), uvB.getY(a), uvB.getX(b), uvB.getY(b), uvB.getX(c), uvB.getY(c));
        }
      });
    }
    return {
      materials: [...materials].sort(),
      colorMap,
      layout: Float32Array.from(lines),
      parts,
      tris: new Map([...tris].map(([k, v]) => [k, Float32Array.from(v)])),
      hiddenFound: [...hiddenFound].sort(),
    };
  }

  /**
   * One mesh's skin-material triangles on the car, per placed object (shown ones only): local positions (x, y, z
   * × 3 per triangle) and skin UVs (u, v × 3, like skinInfo's tris). For the subpart brush on the car.
   */
  skinFaces(mesh: string): Array<{ obj: THREE.Mesh; pos: Float32Array; uv: Float32Array }> {
    const out: Array<{ obj: THREE.Mesh; pos: Float32Array; uv: Float32Array }> = [];
    if (this.skinIgnored.has(mesh)) return out;
    for (const { obj, inst } of this.objects) {
      if (!(obj instanceof THREE.Mesh) || inst.kind === 'light' || inst.mesh !== mesh || !obj.visible) continue;
      const g = obj.geometry as THREE.BufferGeometry;
      const slots = g.userData.slots as string[] | undefined;
      const uvB = g.getAttribute('uvB') as THREE.BufferAttribute | undefined;
      const index = g.getIndex();
      if (!slots || !uvB || !index) continue;
      const p = g.getAttribute('position') as THREE.BufferAttribute;
      const pos: number[] = [];
      const uv: number[] = [];
      g.groups.forEach((grp, gi) => {
        if (!isSkinMaterial(this.materialDefs[this.slotKey(slots[grp.materialIndex ?? gi] ?? '', inst)])) return;
        for (let i = grp.start; i + 2 < grp.start + grp.count; i += 3) {
          for (let k = 0; k < 3; k++) {
            const a = index.getX(i + k);
            pos.push(p.getX(a), p.getY(a), p.getZ(a));
            uv.push(uvB.getX(a), uvB.getY(a));
          }
        }
      });
      if (pos.length) out.push({ obj, pos: Float32Array.from(pos), uv: Float32Array.from(uv) });
    }
    return out;
  }

  /** How many skin materials currently draw from the skin editor (for tests). */
  skinOverridden(): number {
    let n = 0;
    for (const m of this.materials.values()) if (m.userData.skinSaved) n++;
    return n;
  }

  /** The lit preview's environment (created on first use; the studio room three.js ships). */
  private environment(): THREE.Texture {
    if (!this.env) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const room = new RoomEnvironment();
      this.env = pmrem.fromScene(room, 0.04).texture;
      room.dispose();
      pmrem.dispose();
      const mips = (this.env as THREE.Texture & { mipmaps?: unknown[] }).mipmaps?.length ?? 0;
      this.envMaxLod = mips > 1 ? mips - 1 : Math.log2((this.env.image as { width?: number } | undefined)?.width ?? 256);
    }
    return this.env;
  }

  /** Base-colour uniform per slot (for tests). */
  materialColors(): Record<string, number[]> {
    const out: Record<string, number[]> = {};
    for (const [slot, m] of this.materials) out[slot] = (m.uniforms.color!.value as THREE.Vector4).toArray();
    return out;
  }

  getLayer(): ViewLayer {
    return this.layer;
  }

  private requestLayer(slot: string, m: THREE.ShaderMaterial, layer: ViewLayer): void {
    const def = this.materialDefs[slot];
    if (!def) return;
    const kinds: LayerKind[] =
      layer === 'full' ? FULL_VIEW_LAYERS : layer === 'lit' ? LIT_VIEW_LAYERS : layer === 'uv' ? [] : [layer, ...(layer === 'opacity' ? (['baseColor'] as LayerKind[]) : [])];
    for (const kind of kinds) {
      const key = `${slot}|${kind}`;
      if (this.requested.has(key)) continue;
      this.requested.add(key);
      const vpath = def.maps[kind];
      if (vpath) this.useTexture(vpath, { material: m, uniform: LAYER_TEX[kind].uniform, srgb: LAYER_TEX[kind].srgb });
    }
    // layered materials: the stage-1 alpha (base colour × opacity) drives every composited channel
    const l2 = def.layer2;
    if (l2 && layer !== 'uv') {
      const kinds2: LayerKind[] = [
        'baseColor',
        'opacity',
        ...(layer === 'roughness' || layer === 'metallic' ? [layer as LayerKind] : layer === 'lit' ? (['roughness', 'metallic'] as LayerKind[]) : []),
      ];
      for (const kind of kinds2) {
        const key = `${slot}|L2|${kind}`;
        const t = LAYER2_TEX[kind];
        if (this.requested.has(key) || !t) continue;
        this.requested.add(key);
        const vpath = l2.maps[kind];
        if (vpath) this.useTexture(vpath, { material: m, uniform: t.uniform, srgb: t.srgb });
      }
    }
  }

  /** Material for a slot name (created once; textures requested lazily). */
  private materialFor(slot: string): THREE.ShaderMaterial {
    if (!(slot in this.materialDefs)) return this.fallback;
    let m = this.materials.get(slot);
    if (m) return m;
    const def = this.materialDefs[slot] ?? null;
    m = this.makeMaterial(def);
    m.userData.slot = slot;
    this.materials.set(slot, m);
    this.requestLayer(slot, m, 'full');
    if (this.layer !== 'full') this.requestLayer(slot, m, this.layer);
    return m;
  }

  private makeMaterial(def: MaterialMsg | null): THREE.ShaderMaterial {
    const f = def?.baseColorFactor ?? [0.6, 0.6, 0.62, 1];
    const color = new THREE.Vector4(f[0], f[1], f[2], f[3]);
    if (def?.usesPaint) {
      const p = this.paint ?? this.paints[0]?.baseColor;
      if (p) color.set(color.x * p[0], color.y * p[1], color.z * p[2], color.w);
    }
    if (def?.opacityFactor !== undefined) color.w *= def.opacityFactor;
    // only materials that actually blend are transparent (see MaterialIndex.translucent)
    const blended = !!def?.translucent;
    const decal = !!def?.decal;
    const e = def?.emissiveFactor ?? [0, 0, 0];
    const uniforms: Record<string, THREE.IUniform> = {
      color: { value: color },
      roughnessFactor: { value: def?.roughnessFactor ?? 1 },
      metallicFactor: { value: def?.metallicFactor ?? 0 },
      emissiveFactor: { value: new THREE.Vector3(e[0], e[1], e[2]) },
      cutoff: { value: def?.alphaTest ? Math.max(def.alphaRef / 255, 0.01) : -1 },
      opaque: { value: blended ? 0 : 1 },
      layer: { value: LAYER_INDEX[this.layer] },
      fade: { value: 1 },
      envMap: { value: this.environment() },
      envMaxLod: { value: this.envMaxLod },
      exposure: { value: 1 },
      clearCoat: { value: def?.clearCoatFactor ?? 0 },
      clearCoatRough: { value: def?.clearCoatRoughness ?? 0.1 },
      clearCoat2: { value: def?.layer2?.clearCoatFactor ?? def?.clearCoatFactor ?? 0 },
      clearCoatRough2: { value: def?.layer2?.clearCoatRoughness ?? def?.clearCoatRoughness ?? 0.1 },
    };
    for (const [kind, t] of Object.entries(LAYER_TEX) as Array<[LayerKind, { uniform: string }]>) {
      uniforms[t.uniform] = { value: null };
      uniforms[hasName(t.uniform)] = { value: 0 };
      uniforms[`${t.uniform}UV`] = { value: def?.uv?.[kind] ?? 0 };
    }
    // stage 1 (layered material)
    const l2 = def?.layer2;
    const c2 = l2?.baseColorFactor ?? [1, 1, 1, 1];
    uniforms.hasLayer2 = { value: l2 ? 1 : 0 };
    uniforms.color2 = { value: new THREE.Vector4(c2[0], c2[1], c2[2], c2[3]) };
    uniforms.roughness2Factor = { value: l2?.roughnessFactor ?? 1 };
    uniforms.metallic2Factor = { value: l2?.metallicFactor ?? 0 };
    uniforms.skinEdit = { value: 0 };
    uniforms.skinBg = { value: new THREE.Vector3(1, 1, 1) };
    uniforms.skinBgMR = { value: new THREE.Vector2(0, 0) };
    uniforms.reliefTex = { value: null };
    uniforms.reliefK = { value: 1 };
    uniforms.hasSkinRelief = { value: 0 };
    for (const [kind, t] of Object.entries(LAYER2_TEX) as Array<[LayerKind, { uniform: string }]>) {
      uniforms[t.uniform] = { value: null };
      uniforms[hasName(t.uniform)] = { value: 0 };
      uniforms[`${t.uniform}UV`] = { value: l2?.uv?.[kind] ?? 0 };
    }
    const inLayerView = this.layer !== 'full' && this.layer !== 'lit';
    const m = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms,
      transparent: blended && !inLayerView,
      depthWrite: !blended || inLayerView || !!def?.zWrite,
      // decals sit exactly on other surfaces; pull them forward instead of z-fighting
      polygonOffset: decal,
      polygonOffsetFactor: decal ? -1 : 0,
      polygonOffsetUnits: decal ? -4 : 0,
      // winding of converted shapes is not guaranteed; drawing both sides is cheap without lighting
      side: THREE.DoubleSide,
    });
    m.userData.blended = blended;
    m.userData.zWrite = !!def?.zWrite;
    m.userData.def = def;
    if (this.skinOverride) this.applySkin(m);
    return m;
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
    // while the skin editor drives the skin stage, a file texture arriving late is kept for later, not shown
    const saved = slot.material.userData.skinSaved as Record<string, unknown> | undefined;
    if (saved && (SKIN_UNIFORMS as readonly string[]).includes(slot.uniform)) {
      saved[slot.uniform] = t;
      saved[hasName(slot.uniform)] = 1;
      return;
    }
    slot.material.uniforms[slot.uniform]!.value = t;
    slot.material.uniforms[hasName(slot.uniform)]!.value = 1;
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

  private makeTexture(msg: Exclude<TextureMsg, { kind: 'error' }>, srgb: boolean): Promise<THREE.Texture | undefined> {
    return makeTexture(msg, srgb, this.renderer, this.caps, (k, m) => this.warnOnce(k, m));
  }


  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.send({ type: 'log', level: 'warn', message });
  }

  updateVisibility(
    isHidden: (partPath: string) => boolean,
    show: { flexbodies: boolean; props: boolean; lights: boolean; cones: boolean; unbound: boolean },
  ): void {
    for (const { obj, inst } of this.objects) {
      const kindOn = inst.kind === 'flexbody' ? show.flexbodies : inst.kind === 'prop' ? show.props : show.lights;
      obj.visible = kindOn && !isHidden(inst.partPath) && (inst.shownInGame || show.unbound);
      // edit mode: light markers of other parts are clutter
      if (inst.kind === 'light' && obj.userData.tier === 'context') obj.visible = false;
      if (inst.kind === 'light') for (const ch of obj.children) if (ch.userData.lightCone) ch.visible = show.cones;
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

  /** Which material was hit (raycast face -> group -> material). */
  materialAt(hit: THREE.Intersection): MaterialInfo | undefined {
    const obj = hit.object;
    if (!(obj instanceof THREE.Mesh) || !Array.isArray(obj.material)) return undefined;
    const mi = hit.face?.materialIndex ?? 0;
    const m = obj.material[mi] as THREE.ShaderMaterial | undefined;
    const slots = obj.geometry.userData.slots as string[] | undefined;
    if (!m || !slots) return undefined;
    const name = ((m.userData.slot as string | undefined) ?? slots[mi] ?? '').split(TEMPLATE)[0]!;
    return { slot: slots[mi] ?? '', name, def: (m.userData.def as MaterialMsg | null) ?? null };
  }

  /**
   * Skin UV (set 2, wrapped into 0..1) at a raycast hit, if the hit material is a skin material.
   * Interpolated from the hit triangle's corners like the game's sampler would.
   */
  skinUvAt(hit: THREE.Intersection): { uv: [number, number]; mesh: string; part: string } | undefined {
    const obj = hit.object;
    if (!(obj instanceof THREE.Mesh) || !hit.face || !isSkinMaterial(this.materialAt(hit)?.def)) return undefined;
    const g = obj.geometry as THREE.BufferGeometry;
    const uvB = g.getAttribute('uvB') as THREE.BufferAttribute | undefined;
    if (!uvB) return undefined;
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const { a, b, c } = hit.face;
    const corner = (i: number) => new THREE.Vector3().fromBufferAttribute(pos, i);
    const bary = new THREE.Triangle(corner(a), corner(b), corner(c)).getBarycoord(obj.worldToLocal(hit.point.clone()), new THREE.Vector3());
    if (!bary) return undefined;
    const u = uvB.getX(a) * bary.x + uvB.getX(b) * bary.y + uvB.getX(c) * bary.z;
    const v = uvB.getY(a) * bary.x + uvB.getY(b) * bary.y + uvB.getY(c) * bary.z;
    const inst = obj.userData.inst as Instance | undefined;
    return { uv: [u - Math.floor(u), v - Math.floor(v)], mesh: inst?.mesh ?? '', part: inst?.partPath ?? '' };
  }

  /**
   * Every visible spot on the car whose skin UV is (u, v): world positions on skin-material triangles.
   * A skin point can show up more than once (shared UV islands, the same mesh placed twice). Spots closer
   * than 5 mm are merged.
   */
  skinPointsAt(u: number, v: number): Array<{ point: THREE.Vector3; mesh: string; part: string }> {
    const out: Array<{ point: THREE.Vector3; mesh: string; part: string }> = [];
    const pa = new THREE.Vector2();
    const pb = new THREE.Vector2();
    const pc = new THREE.Vector2();
    const p = new THREE.Vector2();
    const bary = new THREE.Vector3();
    for (const { obj, inst } of this.objects) {
      if (!(obj instanceof THREE.Mesh) || inst.kind === 'light' || !obj.visible || this.skinIgnored.has(inst.mesh)) continue;
      const g = obj.geometry as THREE.BufferGeometry;
      const slots = g.userData.slots as string[] | undefined;
      const uvB = g.getAttribute('uvB') as THREE.BufferAttribute | undefined;
      const index = g.getIndex();
      if (!slots || !uvB || !index) continue;
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      obj.updateWorldMatrix(true, false);
      g.groups.forEach((grp, gi) => {
        if (!isSkinMaterial(this.materialDefs[this.slotKey(slots[grp.materialIndex ?? gi] ?? '', inst)])) return;
        for (let i = grp.start; i + 2 < grp.start + grp.count; i += 3) {
          const a = index.getX(i);
          const b = index.getX(i + 1);
          const c = index.getX(i + 2);
          pa.set(uvB.getX(a), uvB.getY(a));
          pb.set(uvB.getX(b), uvB.getY(b));
          pc.set(uvB.getX(c), uvB.getY(c));
          // the triangle may sit in another 0..1 tile than the flat view's: test the point in the triangle's tile
          const tu = Math.floor((pa.x + pb.x + pc.x) / 3);
          const tv = Math.floor((pa.y + pb.y + pc.y) / 3);
          p.set(u + tu, v + tv);
          if (Math.max(pa.x, pb.x, pc.x) < p.x || Math.min(pa.x, pb.x, pc.x) > p.x || Math.max(pa.y, pb.y, pc.y) < p.y || Math.min(pa.y, pb.y, pc.y) > p.y) continue;
          if (!THREE.Triangle.getBarycoord(new THREE.Vector3(p.x, p.y, 0), new THREE.Vector3(pa.x, pa.y, 0), new THREE.Vector3(pb.x, pb.y, 0), new THREE.Vector3(pc.x, pc.y, 0), bary)) continue;
          if (bary.x < -1e-6 || bary.y < -1e-6 || bary.z < -1e-6) continue;
          const point = new THREE.Vector3()
            .addScaledVector(new THREE.Vector3().fromBufferAttribute(pos, a), bary.x)
            .addScaledVector(new THREE.Vector3().fromBufferAttribute(pos, b), bary.y)
            .addScaledVector(new THREE.Vector3().fromBufferAttribute(pos, c), bary.z)
            .applyMatrix4(obj.matrixWorld);
          if (out.some((o) => o.point.distanceTo(point) < 0.005)) continue;
          out.push({ point, mesh: inst.mesh, part: inst.partPath });
        }
      });
    }
    return out;
  }

  /**
   * Where several skin UVs show on the car, in one pass over the skin triangles (the editing handles on the car).
   * Per UV: every spot (merged within 5 mm), with the surface normal (from the vertex normals, world space) and the
   * object, so a drag can raycast just that part.
   */
  skinPointsAtMany(uvs: Array<[number, number]>): Array<Array<{ point: THREE.Vector3; normal?: THREE.Vector3; obj: THREE.Object3D }>> {
    const out = uvs.map(() => [] as Array<{ point: THREE.Vector3; normal?: THREE.Vector3; obj: THREE.Object3D }>);
    if (!uvs.length) return out;
    const pa = new THREE.Vector3();
    const pb = new THREE.Vector3();
    const pc = new THREE.Vector3();
    const bary = new THREE.Vector3();
    const q = new THREE.Vector3();
    const umin = Math.min(...uvs.map((x) => x[0]));
    const umax = Math.max(...uvs.map((x) => x[0]));
    const vmin = Math.min(...uvs.map((x) => x[1]));
    const vmax = Math.max(...uvs.map((x) => x[1]));
    for (const { obj, inst } of this.objects) {
      if (!(obj instanceof THREE.Mesh) || inst.kind === 'light' || !obj.visible || this.skinIgnored.has(inst.mesh)) continue;
      const g = obj.geometry as THREE.BufferGeometry;
      const slots = g.userData.slots as string[] | undefined;
      const uvB = g.getAttribute('uvB') as THREE.BufferAttribute | undefined;
      const index = g.getIndex();
      if (!slots || !uvB || !index) continue;
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      const nor = g.getAttribute('normal') as THREE.BufferAttribute | undefined;
      obj.updateWorldMatrix(true, false);
      const nmat = new THREE.Matrix3().getNormalMatrix(obj.matrixWorld);
      g.groups.forEach((grp, gi) => {
        if (!isSkinMaterial(this.materialDefs[this.slotKey(slots[grp.materialIndex ?? gi] ?? '', inst)])) return;
        for (let i = grp.start; i + 2 < grp.start + grp.count; i += 3) {
          const a = index.getX(i);
          const b = index.getX(i + 1);
          const c = index.getX(i + 2);
          pa.set(uvB.getX(a), uvB.getY(a), 0);
          pb.set(uvB.getX(b), uvB.getY(b), 0);
          pc.set(uvB.getX(c), uvB.getY(c), 0);
          const tu = Math.floor((pa.x + pb.x + pc.x) / 3);
          const tv = Math.floor((pa.y + pb.y + pc.y) / 3);
          const x0 = Math.min(pa.x, pb.x, pc.x) - tu;
          const x1 = Math.max(pa.x, pb.x, pc.x) - tu;
          const y0 = Math.min(pa.y, pb.y, pc.y) - tv;
          const y1 = Math.max(pa.y, pb.y, pc.y) - tv;
          if (x1 < umin || x0 > umax || y1 < vmin || y0 > vmax) continue;
          uvs.forEach(([u, v], k) => {
            if (u < x0 || u > x1 || v < y0 || v > y1) return;
            if (!THREE.Triangle.getBarycoord(q.set(u + tu, v + tv, 0), pa, pb, pc, bary)) return;
            if (bary.x < -1e-6 || bary.y < -1e-6 || bary.z < -1e-6) return;
            const point = new THREE.Vector3()
              .addScaledVector(new THREE.Vector3().fromBufferAttribute(pos, a), bary.x)
              .addScaledVector(new THREE.Vector3().fromBufferAttribute(pos, b), bary.y)
              .addScaledVector(new THREE.Vector3().fromBufferAttribute(pos, c), bary.z)
              .applyMatrix4(obj.matrixWorld);
            if (out[k]!.some((o) => o.point.distanceTo(point) < 0.005)) return;
            const normal = nor
              ? new THREE.Vector3()
                  .addScaledVector(new THREE.Vector3().fromBufferAttribute(nor, a), bary.x)
                  .addScaledVector(new THREE.Vector3().fromBufferAttribute(nor, b), bary.y)
                  .addScaledVector(new THREE.Vector3().fromBufferAttribute(nor, c), bary.z)
                  .applyMatrix3(nmat)
                  .normalize()
              : undefined;
            out[k]!.push({ point, normal, obj });
          });
        }
      });
    }
    return out;
  }

  /**
   * The skin mirror's view of the car (skin editor item 6): the pieces of the skin sheet (UV islands: skin
   * triangles joined by shared vertices, the same spot on the car and on the sheet), which piece a UV is on, and
   * per piece where it lands on the other side of the car: its own vertices mirrored through the car (vehicle
   * x -> -x) onto the nearest skin of the partner part (by name: `partners(mesh)`; none by name: any skin part),
   * and one best-fit placement (UV -> UV) onto the piece most of them hit. Placements are worked out the first
   * time a piece is asked for, then kept; collect this again when the car's meshes change.
   */
  skinMirrorPieces(partners: (mesh: string) => string[]): {
    pieceAt(u: number, v: number): number | undefined;
    /** where a part's pieces land on the other side (the part pairs table, M4): parts, and why some can't */
    landsOn(mesh: string): { onto: string[]; errors: string[] };
    place(piece: number): PiecePlacement;
  } {
    type Tri = { p: THREE.Vector3[]; t: THREE.Vector2[]; mesh: string; v: number[]; box: THREE.Box3 };
    const tris: Tri[] = [];
    const vertPos: THREE.Vector3[] = [];
    const vertUv: THREE.Vector2[] = [];
    const vertKey = new Map<string, number>();
    const parent: number[] = [];
    const root = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
      return i;
    };
    const vehicle = this.root.parent ?? this.root;
    vehicle.updateWorldMatrix(true, false);
    const toVehicle = new THREE.Matrix4().copy(vehicle.matrixWorld).invert();
    let instance = 0;
    for (const { obj, inst } of this.objects) {
      if (!(obj instanceof THREE.Mesh) || inst.kind === 'light' || !obj.visible || this.skinIgnored.has(inst.mesh)) continue;
      const g = obj.geometry as THREE.BufferGeometry;
      const slots = g.userData.slots as string[] | undefined;
      const uvB = g.getAttribute('uvB') as THREE.BufferAttribute | undefined;
      const index = g.getIndex();
      if (!slots || !uvB || !index) continue;
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      obj.updateWorldMatrix(true, false);
      // vehicle space: x is left/right
      const m = new THREE.Matrix4().multiplyMatrices(toVehicle, obj.matrixWorld);
      instance++;
      g.groups.forEach((grp, gi) => {
        if (!isSkinMaterial(this.materialDefs[this.slotKey(slots[grp.materialIndex ?? gi] ?? '', inst)])) return;
        for (let i = grp.start; i + 2 < grp.start + grp.count; i += 3) {
          const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
          const p = ids.map((k) => new THREE.Vector3().fromBufferAttribute(pos, k).applyMatrix4(m));
          // UVs moved into the 0..1 tile the flat view shows (a triangle may sit in another tile)
          const raw = ids.map((k) => new THREE.Vector2(uvB.getX(k), uvB.getY(k)));
          const tu = Math.floor((raw[0]!.x + raw[1]!.x + raw[2]!.x) / 3);
          const tv = Math.floor((raw[0]!.y + raw[1]!.y + raw[2]!.y) / 3);
          const t = raw.map((q) => new THREE.Vector2(q.x - tu, q.y - tv));
          // one vertex per spot on the car and on the sheet (meshes split vertices for normals; those join again)
          const v = p.map((q, k) => {
            const key = `${instance}|${Math.round(t[k]!.x * 1e5)}|${Math.round(t[k]!.y * 1e5)}|${Math.round(q.x * 1e4)}|${Math.round(q.y * 1e4)}|${Math.round(q.z * 1e4)}`;
            let id = vertKey.get(key);
            if (id === undefined) {
              id = vertPos.length;
              vertKey.set(key, id);
              vertPos.push(q);
              vertUv.push(t[k]!);
              parent.push(id);
            }
            return id;
          });
          parent[root(v[1]!)] = root(v[0]!);
          parent[root(v[2]!)] = root(v[0]!);
          tris.push({ p, t, mesh: inst.mesh, v, box: new THREE.Box3().setFromPoints(p) });
        }
      });
    }
    // pieces: compact ids per joined set of vertices
    const pieceOfRoot = new Map<number, number>();
    const pieceVerts: number[][] = [];
    const pieceMesh: string[] = [];
    const triPiece = tris.map((x) => {
      const r = root(x.v[0]!);
      let id = pieceOfRoot.get(r);
      if (id === undefined) {
        id = pieceVerts.length;
        pieceOfRoot.set(r, id);
        pieceVerts.push([]);
        pieceMesh.push(x.mesh);
      }
      return id;
    });
    const vertPiece = new Map<number, number>();
    tris.forEach((x, i) => x.v.forEach((v) => vertPiece.set(v, triPiece[i]!)));
    for (const [v, piece] of vertPiece) pieceVerts[piece]!.push(v);
    // UV grid: the triangles touching each cell
    const N = MIRROR_GRID;
    const grid: number[][] = Array.from({ length: N * N }, () => []);
    const cell = (x: number) => Math.min(N - 1, Math.max(0, Math.floor(x * N)));
    tris.forEach((x, i) => {
      const xs = x.t.map((q) => q.x);
      const ys = x.t.map((q) => q.y);
      for (let cy = cell(Math.min(...ys)); cy <= cell(Math.max(...ys)); cy++) for (let cx = cell(Math.min(...xs)); cx <= cell(Math.max(...xs)); cx++) grid[cy * N + cx]!.push(i);
    });
    // 3D grid for the nearest skin to a mirrored spot
    const all = new THREE.Box3();
    for (const x of tris) all.union(x.box);
    const size = all.getSize(new THREE.Vector3());
    const cs = Math.max(size.x, size.y, size.z, 1e-3) / 48;
    const g3 = new Map<string, number[]>();
    const c3 = (v: number, o: number) => Math.floor((v - o) / cs);
    tris.forEach((x, i) => {
      for (let a = c3(x.box.min.x, all.min.x); a <= c3(x.box.max.x, all.min.x); a++)
        for (let b = c3(x.box.min.y, all.min.y); b <= c3(x.box.max.y, all.min.y); b++)
          for (let c = c3(x.box.min.z, all.min.z); c <= c3(x.box.max.z, all.min.z); c++) {
            const k = `${a}|${b}|${c}`;
            (g3.get(k) ?? g3.set(k, []).get(k)!).push(i);
          }
    });
    const reach = Math.ceil(Math.max(size.x, size.y, size.z) / cs) + 2;
    const tri = new THREE.Triangle();
    const near = new THREE.Vector3();
    /** the nearest skin triangle (of these meshes) to a point: shells of 3D cells outward until nothing nearer can be left */
    const nearest = (q: THREE.Vector3, allowed: Set<string> | undefined): { i: number; at: THREE.Vector3; d: number } | undefined => {
      const ca = c3(q.x, all.min.x);
      const cb = c3(q.y, all.min.y);
      const cc = c3(q.z, all.min.z);
      let best: { i: number; at: THREE.Vector3; d: number } | undefined;
      const seen = new Set<number>();
      for (let r = 0; r <= reach; r++) {
        for (let a = ca - r; a <= ca + r; a++)
          for (let b = cb - r; b <= cb + r; b++)
            for (let c = cc - r; c <= cc + r; c++) {
              if (Math.max(Math.abs(a - ca), Math.abs(b - cb), Math.abs(c - cc)) !== r) continue;
              for (const i of g3.get(`${a}|${b}|${c}`) ?? []) {
                if (seen.has(i)) continue;
                seen.add(i);
                const x = tris[i]!;
                if (allowed && !allowed.has(x.mesh)) continue;
                if (best && x.box.distanceToPoint(q) >= best.d) continue;
                tri.set(x.p[0]!, x.p[1]!, x.p[2]!);
                tri.closestPointToPoint(q, near);
                const d = near.distanceTo(q);
                if (!best || d < best.d) best = { i, at: near.clone(), d };
              }
            }
        // every cell within r of q's cell is done: nothing unseen is nearer than r cells
        if (best && best.d <= r * cs) break;
      }
      return best;
    };
    const meshNames = new Set(tris.map((x) => x.mesh));
    const placed = new Map<number, PiecePlacement>();
    const place = (piece: number): PiecePlacement => {
      const done = placed.get(piece);
      if (done) return done;
      const verts = pieceVerts[piece] ?? [];
      const mesh = pieceMesh[piece] ?? '';
      const named = partners(mesh).filter((n) => meshNames.has(n));
      const allowed = named.length ? new Set(named) : undefined;
      // up to MIRROR_SAMPLES of the piece's vertices, evenly picked
      const step = Math.max(1, Math.floor(verts.length / MIRROR_SAMPLES));
      const hits: Array<{ from: THREE.Vector2; to: THREE.Vector2; piece: number }> = [];
      for (let k = 0; k < verts.length; k += step) {
        const v = verts[k]!;
        const q = vertPos[v]!;
        const goal = new THREE.Vector3(-q.x, q.y, q.z);
        const n = nearest(goal, allowed);
        if (!n) continue;
        const x = tris[n.i]!;
        tri.set(x.p[0]!, x.p[1]!, x.p[2]!);
        const w = tri.getBarycoord(n.at, new THREE.Vector3());
        if (!w) continue;
        const to = new THREE.Vector2(x.t[0]!.x * w.x + x.t[1]!.x * w.y + x.t[2]!.x * w.z, x.t[0]!.y * w.x + x.t[1]!.y * w.y + x.t[2]!.y * w.z);
        hits.push({ from: vertUv[v]!, to, piece: triPiece[n.i]! });
      }
      // onto the piece most of them hit
      const count = new Map<number, number>();
      for (const h of hits) count.set(h.piece, (count.get(h.piece) ?? 0) + 1);
      const target = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      const use = hits.filter((h) => h.piece === target);
      let out: PiecePlacement;
      if (target === undefined || use.length < 3) out = { error: `no skin on ${named.join(' / ') || 'the other side of the car'} for this part (${mesh})` };
      else {
        const fit = fitAffine(use.map((h) => [h.from.x, h.from.y]), use.map((h) => [h.to.x, h.to.y]));
        if (!fit) out = { error: `this piece of ${mesh} is too thin to place its mirror` };
        else if (Math.abs(fit.M[0][0] - 1) + Math.abs(fit.M[1][1] - 1) + Math.abs(fit.M[0][1]) + Math.abs(fit.M[1][0]) < 0.02 && Math.hypot(fit.t[0], fit.t[1]) < 0.002)
          out = { error: 'both sides of the car share this piece of the skin, so it shows on both sides already' };
        else out = { ...fit, part: pieceMesh[target]!, from: mesh };
      }
      placed.set(piece, out);
      return out;
    };
    const baryUv = (x: Tri, u: number, v: number) =>
      THREE.Triangle.getBarycoord(new THREE.Vector3(u, v, 0), new THREE.Vector3(x.t[0]!.x, x.t[0]!.y, 0), new THREE.Vector3(x.t[1]!.x, x.t[1]!.y, 0), new THREE.Vector3(x.t[2]!.x, x.t[2]!.y, 0), new THREE.Vector3());
    const distUv = (x: Tri, u: number, v: number): number => {
      const w = baryUv(x, u, v);
      if (w && w.x >= -1e-9 && w.y >= -1e-9 && w.z >= -1e-9) return 0;
      let d = Infinity;
      for (let k = 0; k < 3; k++) {
        const a = x.t[k]!;
        const b = x.t[(k + 1) % 3]!;
        const ex = b.x - a.x;
        const ey = b.y - a.y;
        const l2 = ex * ex + ey * ey || 1e-18;
        const s = Math.min(1, Math.max(0, ((u - a.x) * ex + (v - a.y) * ey) / l2));
        d = Math.min(d, Math.hypot(u - (a.x + s * ex), v - (a.y + s * ey)));
      }
      return d;
    };
    /** the piece holding a UV; else the nearest piece within MIRROR_REACH */
    const pieceAt = (u: number, v: number): number | undefined => {
      let best: { d: number; i: number } | undefined;
      const r = Math.ceil(MIRROR_REACH * N);
      for (let dr = 0; dr <= r; dr++) {
        for (let cy = cell(v) - dr; cy <= cell(v) + dr; cy++) {
          for (let cx = cell(u) - dr; cx <= cell(u) + dr; cx++) {
            if (cx < 0 || cy < 0 || cx >= N || cy >= N || Math.max(Math.abs(cx - cell(u)), Math.abs(cy - cell(v))) !== dr) continue;
            for (const i of grid[cy * N + cx]!) {
              const d = distUv(tris[i]!, u, v);
              if (d <= MIRROR_REACH && (!best || d < best.d)) best = { d, i };
              if (d === 0) return triPiece[i];
            }
          }
        }
        if (best && best.d <= dr / N) break;
      }
      return best && triPiece[best.i];
    };
    const landsOn = (mesh: string): { onto: string[]; errors: string[] } => {
      const onto = new Set<string>();
      const errors = new Set<string>();
      pieceMesh.forEach((m, piece) => {
        if (m !== mesh) return;
        const r = place(piece);
        if ('error' in r) errors.add(r.error);
        else onto.add(r.part);
      });
      return { onto: [...onto].sort(), errors: [...errors] };
    };
    return { pieceAt, place, landsOn };
  }

  /** Visible pickable objects (light groups are picked through their sphere). */
  pickables(includeContext = false): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const { obj, inst } of this.objects) {
      if (!obj.visible || (!includeContext && obj.userData.tier === 'context')) continue;
      if (inst.kind === 'light') out.push(obj.children[0]!);
      else out.push(obj);
    }
    return out;
  }
}

function hasName(uniform: string): string {
  return `has${uniform[0]!.toUpperCase()}${uniform.slice(1)}`;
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

/** Material key of a slot's skin template (a separate material, so leaving the skin editor restores the slot's own). */
const TEMPLATE = '\u0000skin';
const templateKey = (slot: string) => slot + TEMPLATE;

function override(slot: string, inst: Instance): string {
  for (const [from, to] of inst.materialOverride) if (from === slot) return to;
  return slot;
}

function flexInst(fb: FlexbodyMsg, index: number): Instance {
  return { kind: 'flexbody', index, mesh: fb.mesh, partPath: fb.partPath, src: fb.src, shownInGame: fb.shownInGame, materialOverride: fb.materialOverride };
}

function propInst(p: PropMsg, index: number): Instance {
  return { kind: 'prop', index, mesh: p.mesh, func: p.func, partPath: p.partPath, src: p.src, shownInGame: true, materialOverride: p.materialOverride };
}
