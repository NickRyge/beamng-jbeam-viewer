// The skin editor's flat view: the skin image (UV set 2) on its own WebGL canvas, with pan/zoom, a channel view
// (colour / metallic / roughness) and guides: the UV layout from the meshes, the skin mask (where a skin may
// appear at all) and the current skin as a faded reference. Textures are its own copies (separate GL context).
import * as THREE from 'three';
import type { TextureMsg, WebviewToHost } from '../protocol/messages';
import { makeTexture, textureCaps } from './textures';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = vec2(uv.x, 1.0 - uv.y); // top of the quad = v 0, like the image files
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAG = /* glsl */ `
uniform sampler2D colorTex;
uniform sampler2D metallicTex;
uniform sampler2D roughnessTex;
uniform sampler2D refTex;
uniform sampler2D maskTex;
uniform float channel;
uniform float hasRef;
uniform float refOpacity;
uniform float hasMask;
varying vec2 vUv;
void main() {
  if (channel > 0.5) {
    // data maps: the raw value as grey (what the game reads from .r)
    float v = (channel < 1.5 ? texture2D(metallicTex, vUv) : texture2D(roughnessTex, vUv)).r;
    vec3 g = vec3(v);
    if (hasMask > 0.5) g = mix(g, g * 0.35, 1.0 - texture2D(maskTex, vUv).r);
    gl_FragColor = vec4(g, 1.0);
    return;
  }
  vec3 col = texture2D(colorTex, vUv).rgb;
  if (hasRef > 0.5) col = mix(col, texture2D(refTex, vUv).rgb, refOpacity);
  // outside the skin mask the game never shows the skin: darken
  if (hasMask > 0.5) col = mix(col, col * 0.3, 1.0 - texture2D(maskTex, vUv).r);
  gl_FragColor = linearToOutputTexel(vec4(col, 1.0));
}`;

export interface SkinGuides {
  layout: boolean;
  mask: boolean;
  reference: boolean;
  refOpacity: number;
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
  private readonly loaded = { ref: false, mask: false };
  private refPath: string | undefined;
  private maskPath: string | undefined;
  private layoutCount = 0;
  /** Called when a guide texture has loaded (the HUD shows it). */
  onChange: () => void = () => undefined;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly send: (m: WebviewToHost) => void,
    sources: { color: THREE.Texture; metallic: THREE.Texture; roughness: THREE.Texture },
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.caps = textureCaps(this.renderer);
    this.scene.background = new THREE.Color(0x202124);
    const blank = new THREE.Texture();
    this.quad = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader: FRAG,
        uniforms: {
          colorTex: { value: sources.color },
          metallicTex: { value: sources.metallic },
          roughnessTex: { value: sources.roughness },
          refTex: { value: blank },
          maskTex: { value: blank },
          channel: { value: 0 },
          hasRef: { value: 0 },
          refOpacity: { value: 0.5 },
          hasMask: { value: 0 },
        },
      }),
    );
    this.scene.add(this.quad);
    this.setAspect(2);
    this.attachPanZoom();
  }

  /** Width / height of the skin image (e.g. 2 for 8192x4096). */
  setAspect(aspect: number): void {
    if (!(aspect > 0)) return;
    this.aspect = aspect;
    this.quad.geometry.dispose();
    this.quad.geometry = new THREE.PlaneGeometry(aspect, 1).translate(aspect / 2, -0.5, 0);
    if (this.lines) this.lines.scale.set(aspect, 1, 1);
    this.fit();
  }

  getAspect(): number {
    return this.aspect;
  }

  /** Show the whole image. */
  fit(): void {
    const ca = this.canvas.clientWidth / Math.max(this.canvas.clientHeight, 1);
    this.view = { x: this.aspect / 2, y: -0.5, height: Math.max(1, this.aspect / Math.max(ca, 0.01)) * 1.08 };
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
    this.lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28 }));
    this.lines.scale.set(this.aspect, 1, 1);
    this.scene.add(this.lines);
    this.layoutCount = uv.length / 4;
  }

  /** Where the reference (current skin colour) and the skin mask come from; requested from the host. */
  setSources(refPath: string | undefined, maskPath: string | undefined): void {
    if (refPath !== this.refPath) {
      this.refPath = refPath;
      this.loaded.ref = false;
      this.quad.material.uniforms.hasRef!.value = 0;
      if (refPath) this.request(refPath, 'ref');
    }
    if (maskPath !== this.maskPath) {
      this.maskPath = maskPath;
      this.loaded.mask = false;
      this.quad.material.uniforms.hasMask!.value = 0;
      if (maskPath) this.request(maskPath, 'mask');
    }
  }

  private guides: SkinGuides = { layout: true, mask: true, reference: false, refOpacity: 0.5 };
  setGuides(g: SkinGuides): void {
    this.guides = g;
    this.applyGuides();
  }

  private applyGuides(): void {
    const u = this.quad.material.uniforms;
    u.hasRef!.value = this.guides.reference && this.loaded.ref ? 1 : 0;
    u.refOpacity!.value = this.guides.refOpacity;
    u.hasMask!.value = this.guides.mask && this.loaded.mask ? 1 : 0;
    if (this.lines) this.lines.visible = this.guides.layout;
  }

  /** 0 colour, 1 metallic, 2 roughness */
  setChannel(c: number): void {
    this.quad.material.uniforms.channel!.value = c;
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
    this.quad.material.uniforms[kind === 'ref' ? 'refTex' : 'maskTex']!.value = tex;
    this.loaded[kind] = true;
    // the reference skin decides the canvas aspect (e.g. 8192x4096 = 2)
    if (kind === 'ref' && msg.kind === 'compressed') this.setAspect(msg.width / msg.height);
    if (kind === 'ref' && msg.kind === 'image') {
      const img = (tex.image as ImageBitmap | undefined) ?? undefined;
      if (img?.width) this.setAspect(img.width / img.height);
    }
    this.applyGuides();
    this.onChange();
  }

  state(): { layoutLines: number; refLoaded: boolean; maskLoaded: boolean; aspect: number } {
    return { layoutLines: this.layoutCount, refLoaded: this.loaded.ref, maskLoaded: this.loaded.mask, aspect: this.aspect };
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
    this.renderer.render(this.scene, this.camera);
  }

  /** Canvas pixel -> UV (0..1, may be outside). */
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
    this.canvas.addEventListener('pointerdown', (e) => {
      // pan with the middle or right button (left is for selecting/editing shapes later), or left + Space
      if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) {
        drag = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y };
        this.canvas.setPointerCapture(e.pointerId);
        e.preventDefault();
      }
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const s = this.view.height / this.canvas.clientHeight;
      this.view.x = drag.vx - (e.clientX - drag.x) * s;
      this.view.y = drag.vy + (e.clientY - drag.y) * s;
    });
    this.canvas.addEventListener('pointerup', () => (drag = undefined));
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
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
