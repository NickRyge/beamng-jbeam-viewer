import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { propFramePoint } from '../src/jbeam/assemble/assemble';
import { apply3, globalPropRotation, lightDirection, relocatedPropRotation, toColumnMajor } from '../src/jbeam/math/propTransform';
import { placementMatrix } from '../src/webview/meshes';

// Real etk800 numbers (f5l, f5r, dsh5) and the vanilla steering-wheel baseRotation {-5,0,180}.
const f5l: [number, number, number] = [0.4, -0.9, 0.62];
const f5r: [number, number, number] = [-0.4, -0.9, 0.62];
const dsh5: [number, number, number] = [0.4, -0.364, 0.89];

describe('relocated prop rotation (derived from vanilla steering wheels)', () => {
  const M = relocatedPropRotation(f5l, f5r, dsh5, { x: -5, y: 0, z: 180 });

  it('points a common wheel face (+Z local) at the driver like the in-place etk800_steer', () => {
    // etk800_steer modelled orientation: dish (0, 0.94, 0.34), spokes (-0.01, 0.34, -0.94)
    const dish = apply3(M, [0, 0, 1]);
    const spoke = apply3(M, [0, 1, 0]);
    expect(dish[0] * 0 + dish[1] * 0.94 + dish[2] * 0.34).toBeGreaterThan(0.999);
    expect(spoke[0] * -0.01 + spoke[1] * 0.34 + spoke[2] * -0.94).toBeGreaterThan(0.999);
  });

  it('stands the police spotlight upright (frame Y vertical, baseRotation {0,-177.109,-45})', () => {
    // real ref nodes polSpot3low, polSpot2l, polSpot3 from the patrol ETK800
    const S = relocatedPropRotation([0, 0.075, 1.385], [0.07, 0.005, 1.38], [0, 0.075, 1.55], { x: 0, y: -177.109, z: -45 });
    const stand = apply3(S, [0, 0, -1]); // the stand mesh hangs below its origin
    expect(stand[2]).toBeGreaterThan(0.998);
  });

  it('is a proper rotation (no mirroring)', () => {
    const m = new THREE.Matrix3().fromArray(toColumnMajor(M));
    expect(m.determinant()).toBeCloseTo(1, 6);
  });
});

describe('prop translation frame (docs: X towards idX, Y towards idY, Z = Y × X)', () => {
  it('metres for meshes, fractions for spotlights', () => {
    // docs example frame: X right (-x), Y down (-z): Z must come out backwards (+y)
    const ref: [number, number, number] = [0, 0, 1];
    const xp: [number, number, number] = [-1, 0, 1];
    const yp: [number, number, number] = [0, 0, 0.5];
    expect(propFramePoint(ref, xp, yp, { x: 0, y: 0, z: 0.1 }, false)).toEqual([0, 0.1, 1]);
    expect(propFramePoint(ref, xp, yp, { x: 0.5, y: 0, z: 0 }, false)[0]).toBeCloseTo(-0.5);
    expect(propFramePoint(ref, xp, yp, { x: 0, y: 0.5, z: 0 }, true)[2]).toBeCloseTo(0.75); // half of 0.5 m towards idY
  });
});

describe('placementMatrix (webview)', () => {
  it('relocated prop: local geometry is re-oriented and moved to the target', () => {
    // node chain: the object sits at (1,2,3) in shape space, unrotated
    const nodeMatrix = new THREE.Matrix4().makeTranslation(1, 2, 3).toArray();
    const rot90z = toColumnMajor([0, -1, 0, 1, 0, 0, 0, 0, 1]);
    const m = placementMatrix({ targetPos: [10, 0, 0], targetRot: rot90z }, { origin: [1, 2, 3], nodeMatrix });
    // a vertex 1 m along local +X (shape-space (2,2,3)) ends at target + rot(1,0,0) = (10,1,0)
    const v = new THREE.Vector3(2, 2, 3).applyMatrix4(m);
    expect([v.x, v.y, v.z].map((x) => +x.toFixed(6))).toEqual([10, 1, 0]);
  });

  it('in-place prop keeps the modelled pose; position-only relocation translates', () => {
    const nodeMatrix = new THREE.Matrix4().makeTranslation(1, 2, 3).toArray();
    expect(placementMatrix({}, { origin: [1, 2, 3], nodeMatrix }).equals(new THREE.Matrix4())).toBe(true);
    const t = new THREE.Vector3(1, 2, 3).applyMatrix4(placementMatrix({ targetPos: [0, 0, 0] }, { origin: [1, 2, 3], nodeMatrix }));
    expect([t.x, t.y, t.z]).toEqual([0, 0, 0]);
  });
});

describe('light direction (local +Y of the rest rotation; fitted on 72/74 vanilla lights)', () => {
  it('vanilla global-rotation lights: headlights forward, rear lights back, signals sideways', () => {
    // etk800 lowhighbeam: baseRotationGlobal {-0.57, 0, 180} -> forward (-y) and a hair down
    const head = lightDirection(globalPropRotation({ x: -0.57, y: 0, z: 180 }));
    expect(head[1]).toBeLessThan(-0.99);
    expect(head[2]).toBeLessThan(0);
    // etk800 reverse light: {0,0,0} -> backward (+y)
    expect(lightDirection(globalPropRotation({ x: 0, y: 0, z: 0 }))[1]).toBeCloseTo(1);
    // etk800 fog light {-5,0,180}: forward and down
    const fog = lightDirection(globalPropRotation({ x: -5, y: 0, z: 180 }));
    expect(fog[1]).toBeLessThan(-0.99);
    expect(fog[2]).toBeLessThan(-0.05);
    // etk800 signal_R {0,0,270}: sideways towards -x (the car's right)
    expect(lightDirection(globalPropRotation({ x: 0, y: 0, z: 270 }))[0]).toBeCloseTo(-1);
  });
});