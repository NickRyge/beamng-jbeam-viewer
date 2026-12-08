// The skin editor's flat view: the skin image (UV set 2) on its own WebGL canvas, with pan/zoom, a channel view
// (colour / metallic / roughness) and guides: the UV layout from the meshes, the skin mask (where a skin may
// appear at all) and the current skin as a faded reference. Textures are its own copies (separate GL context).
import * as THREE from 'three';
import type { TextureMsg, WebviewToHost } from '../protocol/messages';
import { LocateMarkers } from './locate';
import type { SkinPart } from './meshes';
import type { SkinTextures } from './skinEdit';
import { makeTexture, textureCaps } from './textures';
import { RELIEF_GLSL } from './reliefGlsl';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = vec2(uv.x, 1.0 - uv.y); // top of the quad = v 0, like the image files
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// what the skin canvas shows at skin-UV t; 'shade' darkens (1 = full, 0.3 = where the game never shows it)
const COMPOSITE = /* glsl */ `
uniform sampler2D colorTex;
uniform sampler2D metallicTex;
uniform sampler2D roughnessTex;
uniform sampler2D refTex;
uniform float channel;
uniform float hasRef;
uniform float refOpacity;
// the layers are premultiplied raw sRGB over transparency; the background is blended in here (like the 2D canvas)
uniform vec3 skinBg;
uniform vec2 skinBgMR;
// relief: the heights, turned into a normal (x = +u, y = +v down the image)
${RELIEF_GLSL}
uniform float hasRelief;
vec4 skinAt(vec2 t, float shade) {
  if (channel > 0.5 && channel < 2.5) {
    // data maps: the raw value as grey (what the game reads from .r)
    vec4 d = channel < 1.5 ? texture2D(metallicTex, t) : texture2D(roughnessTex, t);
    float v = (channel < 1.5 ? skinBgMR.x : skinBgMR.y) * (1.0 - d.a) + d.r;
    return vec4(vec3(v) * mix(0.35, 1.0, shade), 1.0);
  }
  vec4 c = texture2D(colorTex, t);
  vec3 col = sRGBTransferEOTF(vec4(skinBg * (1.0 - c.a) + c.rgb, 1.0)).rgb;
  if (hasRef > 0.5) col = mix(col, texture2D(refTex, t).rgb, refOpacity);
  if (channel > 2.5) {
    // relief view: the colour lit from the top left by the relief (flat skin = as it is)
    vec3 n = hasRelief > 0.5 ? reliefNormal(t) : vec3(0.0, 0.0, 1.0);
    vec3 L = normalize(vec3(-0.5, -0.6, 0.62));
    col *= clamp(0.3 + 0.7 * max(dot(n, L), 0.0) / L.z, 0.0, 1.6);
  }
  return linearToOutputTexel(vec4(col * mix(0.3, 1.0, shade), 1.0));
}`;

// The UV layout lines (positions = skin UV with v negated). In a chosen colour, or with lineContrast on black
// over light skin and white over dark skin: the line reads the skin under itself (no framebuffer tricks).
const LINE_VERT = /* glsl */ `
varying vec2 vSkin;
void main() {
  vSkin = vec2(position.x, -position.y);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const LINE_FRAG = /* glsl */ `
${COMPOSITE}
uniform vec3 lineColor;
uniform float lineOpacity;
uniform float lineContrast;
varying vec2 vSkin;
void main() {
  if (lineContrast > 0.5) {
    float l = dot(skinAt(vSkin, 1.0).rgb, vec3(0.2126, 0.7152, 0.0722)); // display value, 0..1
    gl_FragColor = vec4(vec3(l > 0.45 ? 0.0 : 1.0), lineOpacity);
  } else {
    gl_FragColor = vec4(linearToOutputTexel(vec4(lineColor, 1.0)).rgb, lineOpacity);
  }
}`;

// the whole image; with the mask guide on, dimmed: only the coverage meshes below light up what the game shows
const FRAG = /* glsl */ `
${COMPOSITE}
uniform float dim;
varying vec2 vUv;
void main() {
  gl_FragColor = skinAt(vUv, dim > 0.5 ? 0.0 : 1.0);
}`;

// Skin-material triangles drawn at their skin-UV position, the mask read with the mesh's own UV (like the game)
const COVER_VERT = /* glsl */ `
// position = the skin UV (2 components), uv = the mesh's own UV (three declares both)
uniform float aspect;
varying vec2 vSkin;
varying vec2 vUv0;
void main() {
  vSkin = position.xy;
  vUv0 = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x * aspect, -position.y, 0.005, 1.0);
}`;
const COVER_FRAG = /* glsl */ `
${COMPOSITE}
uniform sampler2D maskTex;
uniform float hasMask;
uniform float maskUV;
varying vec2 vSkin;
varying vec2 vUv0;
void main() {
  float m = hasMask > 0.5 ? texture2D(maskTex, maskUV > 0.5 ? vSkin : vUv0).r : 1.0;
  gl_FragColor = skinAt(vSkin, m);
}`;

export interface SkinGuides {
  layout: boolean;
  mask: boolean;
  reference: boolean;
  refOpacity: number;
  /** colour of the UV layout lines ('#rrggbb') */
  lineColor: string;
  /** opacity of the UV layout lines, 0..1 */
  lineOpacity: number;
  /** always contrasted layout lines: black over light skin, white over dark */
  contrast: boolean;
}

export class SkinView {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(0, 1, 0, -1, -10, 10);
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private lines: THREE.LineSegments | undefined;
  private readonly caps: Set<string>;
  private aspect = 2;
  /** view: centre (in quad units) and how many quad units fit the canvas height */
  private view = { x: 1, y: -0.5, height: 1.15 };
  private readonly waiting = new Map<string, 'ref' | 'mask'>();
  private readonly loaded = { ref: false };
  private refPath: string | undefined;
  private layoutCount = 0;
  /** uniforms every material here shares (the skin canvases, channel, reference) */
  private readonly shared: Record<string, THREE.IUniform>;
  /** coverage: skin-material triangles at their skin-UV position, one material per mask file */
  private readonly cover = new THREE.Group();
  private readonly maskMaterials = new Map<string, THREE.ShaderMaterial>();
  private readonly masks = new Map<string, THREE.Texture>();
  private readonly aspectU: THREE.IUniform<number> = { value: 2 };
  /** Called when a guide texture has loaded (the HUD shows it). */
  onChange: () => void = () => undefined;
  /** "Hide mesh" pick mode: hovering highlights the mesh under the pointer, a left click reports it here. */
  pickMesh = false;
  /** a part picked (Hide mesh / Draw on part); `add`: Shift was held (Draw on part: add or take off a part) */
  onPickMesh: (mesh: string, add: boolean) => void = () => undefined;
  /** The mesh under the pointer while picking changed (undefined: none). */
  onHoverMesh: (mesh: string | undefined) => void = () => undefined;
  private meshTris = new Map<string, Float32Array>();
  private hoverMesh: string | undefined;
  private highlight: THREE.LineSegments | undefined;
  /**
   * Mesh subpart brush (Draw on part → Subpart): a left press/drag paints triangles (Shift: takes them off),
   * Shift+wheel sizes the brush, a double-click takes the linked piece. Reported in skin UV (v down) with the
   * radius in sheet heights.
   */
  brushOn = false;
  /** brush radius in CSS pixels (shared with the car) */
  brushPx = 24;
  onBrush: (u: number, v: number, r: number, phase: 'down' | 'move' | 'up', remove: boolean) => void = () => undefined;
  onBrushLinked: (u: number, v: number, remove: boolean) => void = () => undefined;
  onBrushSize: (px: number) => void = () => undefined;
  /**
   * Mesh subpart lasso (flat skin only): drag draws freehand and closes on release; clicks place points, closed by
   * a click on the first point, a double-click or Enter (finishLasso). Shift at the start: a cut. Reported in skin
   * UV (u, v, ...).
   */
  lassoOn = false;
  onLasso: (pts: number[], cut: boolean) => void = () => undefined;
  private lasso: { pts: number[]; cut: boolean; free: boolean } | undefined;
  private lassoPress: { x: number; y: number; first: boolean; dragged: boolean } | undefined;
  private lassoHover: [number, number] | undefined;
  private brushRing: THREE.LineLoop | undefined;
  private brushAt: [number, number] | undefined;
  private readonly subOverlay = new THREE.Group();
  /** Ctrl+click on the image: the skin UV clicked (0..1, v down like the PNGs). */
  onLocate: (uv: [number, number]) => void = () => undefined;
  /** "Where is this?" markers (docs/texture-editor-spec.md section 3). */
  readonly locate = new LocateMarkers(false);

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly send: (m: WebviewToHost) => void,
    sources: SkinTextures,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.caps = textureCaps(this.renderer);
    this.scene.background = new THREE.Color(0x202124);
    this.shared = {
      colorTex: { value: sources.color },
      metallicTex: { value: sources.metallic },
      roughnessTex: { value: sources.roughness },
      skinBg: { value: sources.bg },
      skinBgMR: { value: sources.bgMR },
      reliefTex: { value: sources.relief },
      reliefK: sources.reliefK,
      hasRelief: sources.hasRelief,
      refTex: { value: new THREE.Texture() },
      channel: { value: 0 },
      hasRef: { value: 0 },
      refOpacity: { value: 0.5 },
    };
    this.quad = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { ...this.shared, dim: { value: 0 } } }),
    );
    this.scene.add(this.quad);
    this.cover.renderOrder = 1;
    this.scene.add(this.cover);
    this.scene.add(this.locate.group);
    this.subOverlay.renderOrder = 4;
    this.scene.add(this.subOverlay);
    this.setAspect(2);
    this.attachPanZoom();
  }

  /** Width / height of the skin image (e.g. 2 for 8192x4096). */
  setAspect(aspect: number): void {
    if (!(aspect > 0)) return;
    this.aspect = aspect;
    this.aspectU.value = aspect;
    this.quad.geometry.dispose();
    this.quad.geometry = new THREE.PlaneGeometry(aspect, 1).translate(aspect / 2, -0.5, 0);
    if (this.lines) this.lines.scale.set(aspect, 1, 1);
    if (this.highlight) this.highlight.scale.set(aspect, 1, 1);
    this.subOverlay.scale.set(aspect, 1, 1);
    this.fit();
  }

  getAspect(): number {
    return this.aspect;
  }

  /** Show the whole image. */
  fit(): void {
    // a margin all round, at least clear of the rulers along the top and left edges (skinTools RULER = 18 px)
    const w = Math.max(this.canvas.clientWidth, 1);
    const h = Math.max(this.canvas.clientHeight, 1);
    const pad = Math.min(Math.max(24, 0.04 * Math.min(w, h)), Math.min(w, h) / 4);
    const cw = w - 2 * pad;
    const ch = h - 2 * pad;
    this.view = { x: this.aspect / 2, y: -0.5, height: Math.max(1, (this.aspect * ch) / cw) * (h / ch) };
  }

  /** Blink markers at these skin UVs; pans to the first one if it is outside the view. */
  showLocate(uvs: Array<[number, number]>): void {
    this.locate.show(uvs.map(([u, v]) => new THREE.Vector3(u * this.aspect, -v, 0.02)));
    const first = uvs[0];
    if (!first) return;
    const r = this.canvas.getBoundingClientRect();
    const halfH = this.view.height / 2;
    const halfW = halfH * (r.width / Math.max(r.height, 1));
    const [x, y] = [first[0] * this.aspect, -first[1]];
    if (Math.abs(x - this.view.x) > halfW * 0.9 || Math.abs(y - this.view.y) > halfH * 0.9) Object.assign(this.view, { x, y });
  }

  /** UV layout: line segments as (u, v) pairs. */
  setLayout(uv: Float32Array): void {
    if (this.lines) {
      this.scene.remove(this.lines);
      this.lines.geometry.dispose();
    }
    const pos = new Float32Array((uv.length / 2) * 3);
    for (let i = 0, j = 0; i < uv.length; i += 2, j += 3) {
      pos[j] = uv[i]!;
      pos[j + 1] = -uv[i + 1]!;
      pos[j + 2] = 0.01;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.lines = new THREE.LineSegments(
      g,
      new THREE.ShaderMaterial({
        vertexShader: LINE_VERT,
        fragmentShader: LINE_FRAG,
        transparent: true,
        uniforms: { ...this.shared, lineColor: { value: new THREE.Color(1, 1, 1) }, lineOpacity: { value: 0.15 }, lineContrast: { value: 0 } },
      }),
    );
    this.lines.scale.set(this.aspect, 1, 1);
    this.scene.add(this.lines);
    this.layoutCount = uv.length / 4;
    this.applyGuides();
  }

  /** Where the reference (the current skin colour) comes from; requested from the host. */
  setReference(refPath: string | undefined): void {
    if (refPath === this.refPath) return;
    this.refPath = refPath;
    this.loaded.ref = false;
    this.shared.hasRef!.value = 0;
    if (refPath) this.request(refPath, 'ref');
  }

  /**
   * Where the skin can show: every skin-material triangle drawn at its skin-UV position, sampling that material's
   * skin mask with the UV set the game uses for it. The buffers are shared with the car view (this context
   * uploads its own copy).
   */
  /** Each shown mesh's skin-UV triangles (from MeshLayer.skinInfo), for picking a mesh on the flat skin. */
  setMeshTris(tris: Map<string, Float32Array>): void {
    this.meshTris = tris;
    if (this.hoverMesh && !tris.has(this.hoverMesh)) this.setHover(undefined);
  }

  /**
   * The mesh whose skin-UV triangle contains (u, v) (v down, like the layout). Where several overlap, the one
   * with the smallest such triangle: the stray detail bits sit on top of the big panels.
   */
  meshAt(u: number, v: number): string | undefined {
    let best: string | undefined;
    let bestArea = Infinity;
    for (const [mesh, t] of this.meshTris) {
      for (let i = 0; i + 5 < t.length; i += 6) {
        const ax = t[i]!, ay = t[i + 1]!, bx = t[i + 2]!, by = t[i + 3]!, cx = t[i + 4]!, cy = t[i + 5]!;
        const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
        if (d === 0) continue;
        const s = ((u - ax) * (cy - ay) - (cx - ax) * (v - ay)) / d;
        const r = ((bx - ax) * (v - ay) - (u - ax) * (by - ay)) / d;
        if (s < 0 || r < 0 || s + r > 1) continue;
        const area = Math.abs(d);
        if (area < bestArea) {
          bestArea = area;
          best = mesh;
        }
      }
    }
    return best;
  }

  /** Outline one mesh's skin-UV triangles in yellow (the pick mode's hover). */
  private setHover(mesh: string | undefined): void {
    if (mesh === this.hoverMesh) return;
    this.hoverMesh = mesh;
    if (this.highlight) {
      this.scene.remove(this.highlight);
      this.highlight.geometry.dispose();
      this.highlight = undefined;
    }
    const t = mesh ? this.meshTris.get(mesh) : undefined;
    if (t) {
      const pos = new Float32Array((t.length / 6) * 18);
      let j = 0;
      for (let i = 0; i + 5 < t.length; i += 6) {
        for (const [p, q] of [[0, 2], [2, 4], [4, 0]] as const) {
          pos.set([t[i + p]!, -t[i + p + 1]!, 0.02, t[i + q]!, -t[i + q + 1]!, 0.02], j);
          j += 6;
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      this.highlight = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffd700, depthTest: false }));
      this.highlight.renderOrder = 5;
      this.highlight.scale.set(this.aspect, 1, 1);
      this.scene.add(this.highlight);
    }
    this.onHoverMesh(mesh);
  }

  /** Outline a mesh's skin UVs in yellow from elsewhere (the part pairs table); undefined clears. */
  highlightMesh(mesh: string | undefined): void {
    const keep = this.onHoverMesh;
    this.onHoverMesh = () => undefined;
    this.setHover(mesh);
    this.onHoverMesh = keep;
  }

  /** Leave the pick mode's hover (when the mode ends). */
  clearHover(): void {
    this.setHover(undefined);
  }

  /** The highlighted mesh (tests). */
  hovered(): string | undefined {
    return this.hoverMesh;
  }

  /**
   * The subpart being brushed: the part's triangles outlined, the chosen ones filled yellow (undefined: off).
   * Triangles are drawn in the 0..1 tile, like the mask.
   */
  setSubpart(part: Float32Array | undefined): void {
    for (const c of [...this.subOverlay.children]) {
      this.subOverlay.remove(c);
      const o = c as THREE.LineSegments;
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    if (!part) return;
    const n = Math.floor(part.length / 6);
    const pos = new Float32Array(n * 18);
    let j = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 6;
      const ox = Math.floor((part[o]! + part[o + 2]! + part[o + 4]!) / 3);
      const oy = Math.floor((part[o + 1]! + part[o + 3]! + part[o + 5]!) / 3);
      const p = [0, 2, 4].map((k) => [part[o + k]! - ox, -(part[o + k + 1]! - oy), 0.03] as const);
      for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) {
        pos.set(p[a]!, (j += 3) - 3);
        pos.set(p[b]!, (j += 3) - 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.subOverlay.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffd700, transparent: true, opacity: 0.35, depthTest: false })));
  }

  /** The lasso being drawn (points so far, the pointer, whether it cuts), for the overlay; undefined: none. */
  lassoDraft(): { pts: number[]; hover?: [number, number]; cut: boolean } | undefined {
    return this.lasso && { pts: this.lasso.pts, hover: this.lasso.free ? undefined : this.lassoHover, cut: this.lasso.cut };
  }
  /** Esc: drop the lasso being drawn (false: there is none). */
  cancelLasso(): boolean {
    if (!this.lasso) return false;
    this.lasso = undefined;
    this.lassoPress = undefined;
    return true;
  }
  /** Backspace: drop the last clicked point (false: no lasso). */
  popLassoPoint(): boolean {
    if (!this.lasso) return false;
    this.lasso.pts.splice(-2, 2);
    if (!this.lasso.pts.length) this.lasso = undefined;
    return true;
  }
  /** Enter / double-click: close the lasso (3 points or more; fewer: dropped). False: no lasso. */
  finishLasso(): boolean {
    const l = this.lasso;
    if (!l) return false;
    this.lasso = undefined;
    this.lassoPress = undefined;
    // points closer than a pixel on screen to the one before are one point (a double-click's second press)
    const k = this.screenMap().k;
    const pts: number[] = [];
    for (let i = 0; i + 1 < l.pts.length; i += 2) {
      const n = pts.length;
      if (n && Math.hypot((l.pts[i]! - pts[n - 2]!) * this.aspect * k, (l.pts[i + 1]! - pts[n - 1]!) * k) < 1) continue;
      pts.push(Math.round(l.pts[i]! * 1e5) / 1e5, Math.round(l.pts[i + 1]! * 1e5) / 1e5);
    }
    if (pts.length >= 6) this.onLasso(pts, l.cut);
    return true;
  }

  /** The brush ring at the pointer (in view units: it stays the same size on screen). */
  private updateBrushRing(): void {
    if (!this.brushOn || !this.brushAt) {
      if (this.brushRing) this.brushRing.visible = false;
      return;
    }
    if (!this.brushRing) {
      const pts: number[] = [];
      for (let i = 0; i < 48; i++) pts.push(Math.cos((i / 48) * Math.PI * 2), Math.sin((i / 48) * Math.PI * 2), 0.05);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      this.brushRing = new THREE.LineLoop(g, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false }));
      this.brushRing.renderOrder = 6;
      this.scene.add(this.brushRing);
    }
    const r = this.brushPx / this.screenMap().k;
    this.brushRing.visible = true;
    this.brushRing.position.set(this.brushAt[0] * this.aspect, -this.brushAt[1], 0);
    this.brushRing.scale.set(r, r, 1);
  }

  /** The brush radius in sheet heights (what onBrush reports). */
  brushRadius(): number {
    return this.brushPx / this.screenMap().k;
  }

  setCoverage(parts: SkinPart[]): void {
    this.fillCover(this.cover, parts, true);
    this.applyGuides();
  }

  /** Draw on one part (item 5): the part shown at full brightness, the rest of the sheet dimmed; undefined: off. */
  private readonly focus = new THREE.Group();
  private focusName: string | undefined;
  setFocusPart(names: readonly string[] | undefined, parts: SkinPart[]): void {
    const name = names?.length ? names.join(' + ') : undefined;
    if (name === this.focusName && (!name || this.focus.children.length)) return;
    this.focusName = name;
    this.fillCover(this.focus, names?.length ? parts.filter((p) => names.includes(p.mesh)) : [], false);
    if (!this.focus.parent) {
      this.focus.renderOrder = 2;
      this.scene.add(this.focus);
    }
    this.applyGuides();
  }
  /** The part the flat view focuses on (tests). */
  focusPart(): string | undefined {
    return this.focus.children.length ? this.focusName : undefined;
  }

  /** Skin-material triangles at their skin-UV position (the mask read with the mesh's own UV, or no mask). */
  private fillCover(into: THREE.Group, parts: SkinPart[], masked: boolean): void {
    for (const c of [...into.children]) {
      into.remove(c);
      ((c as THREE.Mesh).geometry as THREE.BufferGeometry).dispose();
    }
    for (const p of parts) {
      const uvB = p.geometry.getAttribute('uvB');
      const uv = p.geometry.getAttribute('uv');
      const index = p.geometry.getIndex();
      if (!uvB || !uv || !index) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', uvB);
      g.setAttribute('uv', uv);
      g.setIndex(index);
      g.setDrawRange(p.start, p.count);
      // 2-component positions (skin UV): three can't compute bounds (z reads NaN), so give the UV square's
      g.boundingBox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 0));
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0.5, 0.5, 0), Math.SQRT1_2);
      const mesh = new THREE.Mesh(g, this.maskMaterial(masked ? p.mask : undefined, masked ? p.maskUV : 0));
      mesh.frustumCulled = false;
      mesh.renderOrder = masked ? 1 : 2;
      into.add(mesh);
    }
  }

  private maskMaterial(path: string | undefined, maskUV: number): THREE.ShaderMaterial {
    const key = `${path ?? ''}|${maskUV}`;
    let m = this.maskMaterials.get(key);
    if (m) return m;
    m = new THREE.ShaderMaterial({
      vertexShader: COVER_VERT,
      fragmentShader: COVER_FRAG,
      uniforms: { ...this.shared, aspect: this.aspectU, maskTex: { value: this.masks.get(path ?? '') ?? null }, hasMask: { value: this.masks.has(path ?? '') ? 1 : 0 }, maskUV: { value: maskUV } },
      depthTest: false,
      side: THREE.DoubleSide,
    });
    m.userData.mask = path;
    this.maskMaterials.set(key, m);
    if (path && !this.masks.has(path) && !this.waiting.has(path)) this.request(path, 'mask');
    return m;
  }

  private guides: SkinGuides = { layout: true, mask: true, reference: false, refOpacity: 0.5, lineColor: '#ffffff', lineOpacity: 0.15, contrast: false };
  setGuides(g: SkinGuides): void {
    this.guides = g;
    this.applyGuides();
  }

  private applyGuides(): void {
    this.shared.hasRef!.value = this.guides.reference && this.loaded.ref ? 1 : 0;
    this.shared.refOpacity!.value = this.guides.refOpacity;
    // mask guide: dim the whole image, then the coverage lights up what the game can show
    const masking = this.guides.mask && this.cover.children.length > 0;
    // drawing on one part: only that part lights up
    const focusing = this.focus.children.length > 0;
    this.quad.material.uniforms.dim!.value = masking || focusing ? 1 : 0;
    this.cover.visible = masking && !focusing;
    this.focus.visible = focusing;
    if (this.lines) {
      this.lines.visible = this.guides.layout;
      const u = (this.lines.material as THREE.ShaderMaterial).uniforms;
      (u.lineColor!.value as THREE.Color).set(this.guides.lineColor); // sRGB hex → linear
      u.lineOpacity!.value = this.guides.lineOpacity;
      u.lineContrast!.value = this.guides.contrast ? 1 : 0;
    }
  }

  /** The layout lines' look (tests). */
  linesStyle(): { color: string; opacity: number; contrast: boolean } | undefined {
    const u = (this.lines?.material as THREE.ShaderMaterial | undefined)?.uniforms;
    return u && { color: `#${(u.lineColor!.value as THREE.Color).getHexString()}`, opacity: u.lineOpacity!.value as number, contrast: u.lineContrast!.value === 1 };
  }

  /**
   * The whole skin image rendered at w×h into RGBA bytes (rows top first), for PNGs an agent or the user looks at.
   * `guides` off: the skin as it will look (colour on its background). On: the mask contrast (what the game never
   * shows darkened) and the UV layout lines, contrasted, like the flat view; meshes the user hid with Hide mesh are
   * left out of both, since the layout and coverage are built without them. Never the reference, the part focus,
   * a hover outline or the locate markers.
   */
  renderImage(w: number, h: number, guides: boolean): Uint8Array {
    const keep = {
      dim: this.quad.material.uniforms.dim!.value as number,
      cover: this.cover.visible,
      focus: this.focus.visible,
      lines: this.lines?.visible ?? false,
      lineOpacity: this.lines ? ((this.lines.material as THREE.ShaderMaterial).uniforms.lineOpacity!.value as number) : 0,
      lineContrast: this.lines ? ((this.lines.material as THREE.ShaderMaterial).uniforms.lineContrast!.value as number) : 0,
      highlight: this.highlight?.visible ?? false,
      locate: this.locate.group.visible,
      hasRef: this.shared.hasRef!.value as number,
      channel: this.shared.channel!.value as number,
      background: this.scene.background,
    };
    const masking = guides && this.cover.children.length > 0;
    this.quad.material.uniforms.dim!.value = masking ? 1 : 0;
    this.cover.visible = masking;
    this.focus.visible = false;
    if (this.lines) {
      this.lines.visible = guides;
      const u = (this.lines.material as THREE.ShaderMaterial).uniforms;
      u.lineOpacity!.value = 0.6;
      u.lineContrast!.value = 1;
    }
    if (this.highlight) this.highlight.visible = false;
    this.locate.group.visible = false;
    this.shared.hasRef!.value = 0;
    this.shared.channel!.value = 0;
    this.scene.background = null;
    const cam = new THREE.OrthographicCamera(0, this.aspect, 0, -1, -10, 10);
    const rt = new THREE.WebGLRenderTarget(w, h, { samples: 4, colorSpace: THREE.SRGBColorSpace });
    const out = new Uint8Array(w * h * 4);
    const clear = { color: this.renderer.getClearColor(new THREE.Color()), alpha: this.renderer.getClearAlpha() };
    try {
      this.renderer.setRenderTarget(rt);
      this.renderer.setClearColor(0x000000, 1);
      this.renderer.clear();
      this.renderer.render(this.scene, cam);
      this.renderer.readRenderTargetPixels(rt, 0, 0, w, h, out);
    } finally {
      this.renderer.setRenderTarget(null);
      this.renderer.setClearColor(clear.color, clear.alpha);
      rt.dispose();
      this.quad.material.uniforms.dim!.value = keep.dim;
      this.cover.visible = keep.cover;
      this.focus.visible = keep.focus;
      if (this.lines) {
        this.lines.visible = keep.lines;
        const u = (this.lines.material as THREE.ShaderMaterial).uniforms;
        u.lineOpacity!.value = keep.lineOpacity;
        u.lineContrast!.value = keep.lineContrast;
      }
      if (this.highlight) this.highlight.visible = keep.highlight;
      this.locate.group.visible = keep.locate;
      this.shared.hasRef!.value = keep.hasRef;
      this.shared.channel!.value = keep.channel;
      this.scene.background = keep.background;
    }
    return flipRows(out, w, h);
  }

  /** 0 colour, 1 metallic, 2 roughness */
  setChannel(c: number): void {
    this.shared.channel!.value = c;
  }

  private request(vpath: string, kind: 'ref' | 'mask'): void {
    this.waiting.set(vpath, kind);
    this.send({ type: 'texture/request', vpath });
  }

  /** Every texture/data message passes here; only the ones this view asked for are used. */
  async onTexture(msg: TextureMsg): Promise<void> {
    const kind = this.waiting.get(msg.vpath);
    if (!kind) return;
    this.waiting.delete(msg.vpath);
    if (msg.kind === 'error') return;
    const tex = await makeTexture(msg, kind === 'ref', this.renderer, this.caps, (_k, m) => this.send({ type: 'log', level: 'warn', message: m }));
    if (!tex) return;
    if (kind === 'mask') {
      this.masks.set(msg.vpath, tex);
      for (const m of this.maskMaterials.values()) {
        if (m.userData.mask !== msg.vpath) continue;
        m.uniforms.maskTex!.value = tex;
        m.uniforms.hasMask!.value = 1;
      }
      this.applyGuides();
      this.onChange();
      return;
    }
    this.shared.refTex!.value = tex;
    this.loaded.ref = true;
    // the reference skin decides the canvas aspect (e.g. 8192x4096 = 2)
    if (kind === 'ref' && msg.kind === 'compressed') this.setAspect(msg.width / msg.height);
    if (kind === 'ref' && msg.kind === 'image') {
      const img = (tex.image as ImageBitmap | undefined) ?? undefined;
      if (img?.width) this.setAspect(img.width / img.height);
    }
    this.applyGuides();
    this.onChange();
  }

  state(): { layoutLines: number; refLoaded: boolean; maskLoaded: boolean; masks: number; maskUVs: number[]; coverage: number; aspect: number } {
    const wanted = new Set([...this.maskMaterials.values()].map((m) => m.userData.mask as string | undefined).filter((p): p is string => !!p));
    return {
      layoutLines: this.layoutCount,
      refLoaded: this.loaded.ref,
      maskLoaded: wanted.size > 0 && [...wanted].every((p) => this.masks.has(p)),
      masks: wanted.size,
      /** UV set each mask is read with (0 = the mesh's own UV, 1 = the skin UV) */
      maskUVs: [...this.maskMaterials.values()].map((m) => m.uniforms.maskUV!.value as number),
      coverage: this.cover.children.length,
      aspect: this.aspect,
    };
  }

  /** RGBA the flat view shows at a skin UV (renders, then reads the pixel back; tests). */
  pixelAt(u: number, v: number): number[] {
    this.render();
    const gl = this.renderer.getContext();
    const m = this.screenMap();
    const dpr = this.renderer.getPixelRatio();
    const x = Math.floor((m.ox + u * m.aspect * m.k) * dpr);
    const y = this.canvas.height - 1 - Math.floor((m.oy + v * m.k) * dpr);
    const out = new Uint8Array(4);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return [...out];
  }

  render(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    if (this.canvas.width !== Math.floor(w * this.renderer.getPixelRatio()) || this.canvas.height !== Math.floor(h * this.renderer.getPixelRatio())) {
      this.renderer.setSize(w, h, false);
    }
    const halfH = this.view.height / 2;
    const halfW = halfH * (w / h);
    Object.assign(this.camera, { left: this.view.x - halfW, right: this.view.x + halfW, top: this.view.y + halfH, bottom: this.view.y - halfH });
    this.camera.updateProjectionMatrix();
    this.locate.update(this.view.height * 0.05);
    this.updateBrushRing();
    this.renderer.render(this.scene, this.camera);
  }

  /** Canvas pixel -> UV (0..1, may be outside). */
  /**
   * Skin UV -> canvas pixels (CSS): x = ox + u * aspect * k, y = oy + v * k. k = pixels per image height,
   * so a shape drawn with shapePath(s, aspect * k, k) and translated by (ox, oy) sits on the image.
   */
  screenMap(): { ox: number; oy: number; k: number; aspect: number } {
    const w = this.canvas.clientWidth;
    const h = Math.max(this.canvas.clientHeight, 1);
    const halfH = this.view.height / 2;
    const halfW = halfH * (w / h);
    const k = h / this.view.height;
    return { ox: -(this.view.x - halfW) * k, oy: (this.view.y + halfH) * k, k, aspect: this.aspect };
  }

  /** Where a skin UV is on screen (client px; the inverse of toUV). */
  toClient(u: number, v: number): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    const halfH = this.view.height / 2;
    const halfW = halfH * (r.width / r.height);
    return [r.left + ((u * this.aspect - this.view.x + halfW) / (2 * halfW)) * r.width, r.top + ((this.view.y + halfH + v) / (2 * halfH)) * r.height];
  }

  /** Centre of a mesh's first skin-UV triangle (tests). */
  meshPoint(mesh: string): [number, number] | undefined {
    const t = this.meshTris.get(mesh);
    return t && t.length >= 6 ? [(t[0]! + t[2]! + t[4]!) / 3, (t[1]! + t[3]! + t[5]!) / 3] : undefined;
  }

  toUV(clientX: number, clientY: number): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    const halfH = this.view.height / 2;
    const halfW = halfH * (r.width / r.height);
    const x = this.view.x - halfW + ((clientX - r.left) / r.width) * 2 * halfW;
    const y = this.view.y + halfH - ((clientY - r.top) / r.height) * 2 * halfH;
    return [x / this.aspect, -y];
  }

  private attachPanZoom(): void {
    let drag: { x: number; y: number; vx: number; vy: number } | undefined;
    let painting: { remove: boolean } | undefined;
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.lassoOn && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.stopImmediatePropagation();
        e.preventDefault();
        const [u, v] = this.toUV(e.clientX, e.clientY);
        this.canvas.setPointerCapture(e.pointerId);
        if (!this.lasso) {
          this.lasso = { pts: [u, v], cut: e.shiftKey, free: false };
          this.lassoPress = { x: e.clientX, y: e.clientY, first: true, dragged: false };
          return;
        }
        // a click on the first point closes it
        const [fx, fy] = this.toClient(this.lasso.pts[0]!, this.lasso.pts[1]!);
        if (this.lasso.pts.length >= 6 && Math.hypot(e.clientX - fx, e.clientY - fy) <= 8) {
          this.finishLasso();
          return;
        }
        this.lasso.pts.push(u, v);
        this.lassoPress = { x: e.clientX, y: e.clientY, first: false, dragged: false };
        return;
      }
      if (this.brushOn && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // the brush owns the left button: the drawing tools (registered after this) never see it
        e.stopImmediatePropagation();
        e.preventDefault();
        const [u, v] = this.toUV(e.clientX, e.clientY);
        painting = { remove: e.shiftKey };
        this.brushAt = [u, v];
        this.canvas.setPointerCapture(e.pointerId);
        this.onBrush(u, v, this.brushRadius(), 'down', painting.remove);
        return;
      }
      if (this.pickMesh && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // the pick mode owns the left click: the drawing tools (registered after this) never see it
        e.stopImmediatePropagation();
        e.preventDefault();
        const [u, v] = this.toUV(e.clientX, e.clientY);
        const mesh = this.meshAt(u, v);
        if (mesh) this.onPickMesh(mesh, e.shiftKey);
        return;
      }
      if (e.button === 0 && (e.ctrlKey || e.metaKey) && !e.altKey) {
        const [u, v] = this.toUV(e.clientX, e.clientY);
        this.onLocate([u, v]);
        e.preventDefault();
        return;
      }
      // pan with the middle or right button (left is for selecting/editing shapes later), or left + Space
      if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) {
        drag = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y };
        this.canvas.setPointerCapture(e.pointerId);
        e.preventDefault();
      }
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (this.lassoOn) {
        this.lassoHover = this.toUV(e.clientX, e.clientY);
        const p = this.lassoPress;
        if (p && this.lasso && e.buttons & 1) {
          e.stopImmediatePropagation();
          // dragging adds points along the way (freehand), one every 3 screen pixels
          const n = this.lasso.pts.length;
          const [lx, ly] = this.toClient(this.lasso.pts[n - 2]!, this.lasso.pts[n - 1]!);
          if (Math.hypot(e.clientX - lx, e.clientY - ly) >= 3) {
            this.lasso.pts.push(...this.lassoHover);
            p.dragged = true;
            if (p.first) this.lasso.free = true;
          }
        }
        return;
      }
      if (this.brushOn) {
        const [u, v] = this.toUV(e.clientX, e.clientY);
        this.brushAt = [u, v];
        if (painting) {
          e.stopImmediatePropagation();
          this.onBrush(u, v, this.brushRadius(), 'move', painting.remove);
        }
      }
      if (this.pickMesh && !drag) {
        const [u, v] = this.toUV(e.clientX, e.clientY);
        this.setHover(this.meshAt(u, v));
      }
      if (!drag) return;
      const s = this.view.height / this.canvas.clientHeight;
      this.view.x = drag.vx - (e.clientX - drag.x) * s;
      this.view.y = drag.vy + (e.clientY - drag.y) * s;
    });
    this.canvas.addEventListener('pointerup', (e) => {
      drag = undefined;
      if (this.lassoPress) {
        e.stopImmediatePropagation();
        const p = this.lassoPress;
        this.lassoPress = undefined;
        // a lasso begun with a drag is freehand: it closes on release
        if (p.first && p.dragged) this.finishLasso();
        return;
      }
      if (!painting) return;
      e.stopImmediatePropagation();
      const [u, v] = this.toUV(e.clientX, e.clientY);
      const remove = painting.remove;
      painting = undefined;
      this.onBrush(u, v, this.brushRadius(), 'up', remove);
    });
    this.canvas.addEventListener('pointerleave', () => (this.brushAt = undefined));
    this.canvas.addEventListener('dblclick', (e) => {
      if (this.lassoOn && e.button === 0) {
        e.stopImmediatePropagation();
        e.preventDefault();
        this.finishLasso();
        return;
      }
      if (!this.brushOn || e.button !== 0) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      const [u, v] = this.toUV(e.clientX, e.clientY);
      this.onBrushLinked(u, v, e.shiftKey);
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        // the subpart brush: Shift+wheel sizes it (some systems turn Shift+wheel into a sideways scroll)
        if (this.brushOn && e.shiftKey) {
          e.stopImmediatePropagation();
          this.onBrushSize(this.brushPx * Math.exp(-(e.deltaY || e.deltaX) * 0.0015));
          return;
        }
        // zoom around the pointer
        const [u, v] = this.toUV(e.clientX, e.clientY);
        const k = Math.exp(e.deltaY * 0.0015);
        const nh = Math.min(Math.max(this.view.height * k, 0.02), 6);
        const px = u * this.aspect;
        const py = -v;
        this.view.x = px + (this.view.x - px) * (nh / this.view.height);
        this.view.y = py + (this.view.y - py) * (nh / this.view.height);
        this.view.height = nh;
      },
      { passive: false },
    );
  }
}

/** GL reads rows bottom first; images are top first. Alpha made opaque (the image covers the whole target). */
export function flipRows(px: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(px.length);
  const row = w * 4;
  for (let y = 0; y < h; y++) out.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  return out;
}

/** RGBA bytes (rows top first) -> PNG bytes. */
export async function encodePng(px: Uint8Array, w: number, h: number): Promise<Uint8Array> {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(px.buffer, px.byteOffset, px.length), w, h), 0, 0);
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
  c.width = c.height = 0;
  if (!blob) throw new Error(`could not encode a ${w}×${h} PNG`);
  return new Uint8Array(await blob.arrayBuffer());
}
