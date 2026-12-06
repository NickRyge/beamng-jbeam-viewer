// "Where is this?" markers for the skin editor: Ctrl+click a spot on the car or on the flat skin, and the same
// spot blinks in both views. One ring sprite per spot, drawn on top of everything; blinks, then stays until cleared.
import * as THREE from 'three';
import { invalidate } from './frame';

/** How long the markers blink before they stay steady (ms). */
export const BLINK_MS = 3000;

let ringTexture: THREE.CanvasTexture | undefined;

/** A yellow ring with a dark outline and a centre dot (readable on any skin colour). */
function ring(): THREE.CanvasTexture {
  if (ringTexture) return ringTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const circle = (r: number, width: number, style: string) => {
    g.beginPath();
    g.arc(32, 32, r, 0, Math.PI * 2);
    g.lineWidth = width;
    g.strokeStyle = style;
    g.stroke();
  };
  circle(24, 9, 'rgba(0,0,0,0.85)');
  circle(24, 5, '#ffe500');
  g.fillStyle = 'rgba(0,0,0,0.85)';
  g.fillRect(29, 29, 6, 6);
  g.fillStyle = '#ffe500';
  g.fillRect(30, 30, 4, 4);
  ringTexture = new THREE.CanvasTexture(c);
  ringTexture.colorSpace = THREE.SRGBColorSpace;
  return ringTexture;
}

/** Locate markers in one scene. */
export class LocateMarkers {
  readonly group = new THREE.Group();
  private readonly material: THREE.SpriteMaterial;
  private start = 0;

  /** screenConstant: size in screen units (perspective view); else the caller sets the world size per frame. */
  constructor(private readonly screenConstant: boolean) {
    this.material = new THREE.SpriteMaterial({ map: ring(), depthTest: false, depthWrite: false, transparent: true, sizeAttenuation: !screenConstant });
    this.group.renderOrder = 10;
  }

  /** Show markers at these points (replacing the previous ones) and start blinking. */
  show(points: THREE.Vector3[]): void {
    this.clear();
    for (const p of points) {
      const s = new THREE.Sprite(this.material);
      s.position.copy(p);
      s.renderOrder = 10;
      if (this.screenConstant) s.scale.setScalar(0.07);
      this.group.add(s);
    }
    this.start = performance.now();
    invalidate();
  }

  clear(): void {
    this.group.clear();
    invalidate();
  }

  /** Still blinking: the views keep drawing until it stops. */
  get blinking(): boolean {
    return this.group.children.length > 0 && performance.now() - this.start < BLINK_MS + 100;
  }

  get count(): number {
    return this.group.children.length;
  }

  /** Per frame: blink (opacity pulses) for BLINK_MS, then steady. `worldSize`: sprite size for the flat view. */
  update(worldSize?: number): void {
    if (!this.group.children.length) return;
    const t = performance.now() - this.start;
    this.material.opacity = t < BLINK_MS ? 0.25 + 0.75 * (0.5 + 0.5 * Math.cos((t / 250) * Math.PI)) : 1;
    if (worldSize !== undefined) for (const s of this.group.children) s.scale.setScalar(worldSize);
  }
}
