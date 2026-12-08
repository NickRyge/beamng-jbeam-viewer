// Mesh subpart brush on the car: which of a part's skin triangles are visible under a round brush. The part's
// triangles are drawn into an offscreen target with their number as the colour, behind the whole car drawn
// depth-only, so only faces you can see are found. Redrawn only when the camera, size or part changes.
import * as THREE from 'three';
import { triKey, type PartTris } from '../skin/subpart';

const VERT = `
attribute vec3 faceId;
varying vec3 vId;
void main() {
  vId = faceId;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const FRAG = `
varying vec3 vId;
void main() { gl_FragColor = vec4(vId, 1.0); }`;

export interface CarFaces {
  obj: THREE.Mesh;
  /** local positions, x, y, z × 3 per triangle */
  pos: Float32Array;
  /** skin UVs, u, v × 3 per triangle */
  uv: Float32Array;
}

export class FacePicker {
  private target: THREE.WebGLRenderTarget | undefined;
  private readonly idScene = new THREE.Scene();
  /** car triangle number (id - 1) -> the part's triangles (PartTris indices) it shows */
  private idTris: number[][] = [];
  private stamp = '';
  private partKey = '';
  private readonly depthMat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  private readonly idMat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.DoubleSide,
    depthFunc: THREE.LessEqualDepth,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  });

  /** The part to pick from: its triangles on the car, matched to the part's skin triangles by their UV. */
  setPart(key: string, faces: CarFaces[], part: PartTris): void {
    if (key === this.partKey) return;
    this.clear();
    this.partKey = key;
    for (const f of faces) {
      const n = f.pos.length / 9;
      const ids = new Uint8Array(n * 9);
      for (let i = 0; i < n; i++) {
        const [u, v] = triKey(f.uv, i);
        this.idTris.push(part.withKey(u, v));
        const id = this.idTris.length;
        for (let k = 0; k < 3; k++) ids.set([id & 255, (id >> 8) & 255, (id >> 16) & 255], i * 9 + k * 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(f.pos, 3));
      g.setAttribute('faceId', new THREE.BufferAttribute(ids, 3, true));
      const m = new THREE.Mesh(g, this.idMat);
      m.matrixAutoUpdate = false;
      m.userData.src = f.obj;
      m.frustumCulled = false;
      this.idScene.add(m);
    }
  }

  /** Forget the part (the next setPart builds again). */
  clear(): void {
    for (const c of [...this.idScene.children]) {
      this.idScene.remove(c);
      (c as THREE.Mesh).geometry.dispose();
    }
    this.idTris = [];
    this.partKey = '';
    this.stamp = '';
  }

  /**
   * The part's triangles (PartTris indices) visible within r CSS pixels of (x, y) (canvas CSS pixels; r 0: the
   * one pixel under the point).
   */
  pick(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, x: number, y: number, r: number): Set<number> {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const dpr = renderer.getPixelRatio();
    const stamp = [size.x, size.y, ...camera.matrixWorld.elements, ...camera.projectionMatrix.elements].join(',');
    if (!this.target || this.target.width !== size.x || this.target.height !== size.y) {
      this.target?.dispose();
      this.target = new THREE.WebGLRenderTarget(size.x, size.y, { depthBuffer: true });
      this.stamp = '';
    }
    if (stamp !== this.stamp) {
      this.stamp = stamp;
      this.draw(renderer, scene, camera);
    }
    const cx = x * dpr;
    const cy = size.y - y * dpr;
    const R = Math.max(r * dpr, 0.5);
    const x0 = Math.max(0, Math.floor(cx - R));
    const y0 = Math.max(0, Math.floor(cy - R));
    const x1 = Math.min(size.x, Math.ceil(cx + R));
    const y1 = Math.min(size.y, Math.ceil(cy + R));
    const out = new Set<number>();
    if (x1 <= x0 || y1 <= y0) return out;
    const w = x1 - x0;
    const h = y1 - y0;
    const px = new Uint8Array(w * h * 4);
    renderer.readRenderTargetPixels(this.target, x0, y0, w, h, px);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const dx = x0 + i + 0.5 - cx;
        const dy = y0 + j + 0.5 - cy;
        if (dx * dx + dy * dy > R * R && !(r === 0 && i === 0 && j === 0)) continue;
        const o = (j * w + i) * 4;
        const id = px[o]! | (px[o + 1]! << 8) | (px[o + 2]! << 16);
        if (id) for (const t of this.idTris[id - 1] ?? []) out.add(t);
      }
    }
    return out;
  }

  private draw(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
    const keep = { target: renderer.getRenderTarget(), clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(), auto: renderer.autoClear, bg: scene.background, override: scene.overrideMaterial };
    for (const c of this.idScene.children) {
      const src = c.userData.src as THREE.Object3D;
      let shown = true;
      src.traverseAncestors((a) => (shown &&= a.visible));
      c.visible = shown && src.visible;
      src.updateWorldMatrix(true, false);
      c.matrix.copy(src.matrixWorld);
      c.matrixWorld.copy(src.matrixWorld);
    }
    try {
      renderer.setRenderTarget(this.target!);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, true);
      renderer.autoClear = false;
      scene.background = null;
      // the whole car, depth only: it hides the part's faces behind it
      scene.overrideMaterial = this.depthMat;
      renderer.render(scene, camera);
      scene.overrideMaterial = keep.override;
      renderer.render(this.idScene, camera);
    } finally {
      scene.overrideMaterial = keep.override;
      scene.background = keep.bg;
      renderer.autoClear = keep.auto;
      renderer.setClearColor(keep.clear, keep.alpha);
      renderer.setRenderTarget(keep.target);
    }
  }

  dispose(): void {
    this.clear();
    this.target?.dispose();
    this.target = undefined;
  }
}
