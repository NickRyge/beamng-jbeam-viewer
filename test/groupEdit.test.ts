import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { centre, eigenSym3, groupTransform, mirrorPartNames, mirrorPartner, mirrorX, selectionAxes } from '../src/webview/groupEdit';

describe('group editing math', () => {
  it('mirror partners: by l/r name on the other side, else by mirrored position; none for centre nodes', () => {
    const ids = ['polSpot1l', 'polSpot1r', 'polSpot3', 'rf2l', 'rf2r', 'odd', 'twin', 'lonely'];
    const pos = [0.07, 0, 1, -0.07, 0, 1, 0, 0, 1, 0.5, 1, 1, -0.5, 1, 1, 0.3, 0.2, 0.1, -0.3, 0.2, 0.1, 0.9, 0, 0];
    const all = ids.map((_, i) => i);
    expect(mirrorPartner(0, ids, pos, all)).toBe(1);
    expect(mirrorPartner(1, ids, pos, all)).toBe(0);
    expect(mirrorPartner(3, ids, pos, all)).toBe(4);
    expect(mirrorPartner(2, ids, pos, all)).toBeUndefined(); // centre
    expect(mirrorPartner(5, ids, pos, all)).toBe(6); // by position
    expect(mirrorPartner(7, ids, pos, all)).toBeUndefined();
    // only candidates count (partners in other parts are not moved)
    expect(mirrorPartner(0, ids, pos, [0, 2])).toBeUndefined();
  });

  it('group transform: rotate and scale about the pivot, then move', () => {
    const t = { position: new THREE.Vector3(1, 0, 0), quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), scale: new THREE.Vector3(2, 2, 2) };
    // pivot (1,0,0); a point 1 m in +X from the pivot -> scaled to 2 m, rotated 90 deg about Z -> +Y
    const p = groupTransform(t, [1, 0, 0], [2, 0, 0]);
    expect(p[0]).toBeCloseTo(1);
    expect(p[1]).toBeCloseTo(2);
    expect(p[2]).toBeCloseTo(0);
    // identity keeps points
    const id = { position: new THREE.Vector3(0.5, 0.5, 0.5), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3(1, 1, 1) };
    expect(groupTransform(id, [0.5, 0.5, 0.5], [3, 2, 1])).toEqual([3, 2, 1]);
    expect(mirrorX([1, 2, 3])).toEqual([-1, 2, 3]);
    expect(centre([0, 1], [0, 0, 0, 2, 4, 6])).toEqual([1, 2, 3]);
  });

  it('selection axes: principal spread first, stable signs; scaling along them', () => {
    const e = eigenSym3([2, 0, 0, 0, 5, 0, 0, 0, 1]);
    expect(e.values.map((v) => +v.toFixed(9))).toEqual([2, 5, 1]);
    // nodes along a line 30 deg from X in the XY plane, a little spread in Z
    const a = (30 * Math.PI) / 180;
    const pts = [-1, -0.5, 0, 0.5, 1].flatMap((t) => [
      [t * Math.cos(a), t * Math.sin(a), 0.05] as [number, number, number],
      [t * Math.cos(a), t * Math.sin(a), -0.05] as [number, number, number],
    ]);
    const q = selectionAxes(pts);
    const x = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    expect(x.x).toBeCloseTo(Math.cos(a), 6);
    expect(x.y).toBeCloseTo(Math.sin(a), 6);
    const y = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    expect(y.z).toBeCloseTo(1, 6); // the small Z spread is the second axis (nothing sideways), leaning +Z
    expect(selectionAxes([[1, 2, 3]]).equals(new THREE.Quaternion())).toBe(true);
    // two nodes along +Y only (regression: the spread check looked at the wrong eigenvalue)
    const qy = selectionAxes([[0.5, 0, 0], [0.5, 1, 0]]);
    const xy = new THREE.Vector3(1, 0, 0).applyQuaternion(qy);
    expect([xy.x, xy.y, xy.z].map((v) => +v.toFixed(6) + 0)).toEqual([0, 1, 0]);
    // scale 2 along the gizmo's own X (here vehicle +Y): a point 1 m along it goes to 2 m; nothing else moves
    const q0 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    const t = { position: new THREE.Vector3(0, 0, 0), quaternion: q0.clone(), scale: new THREE.Vector3(2, 1, 1) };
    const p = groupTransform(t, [0, 0, 0], [0, 1, 0], q0);
    expect(p.map((v) => +v.toFixed(9))).toEqual([0, 2, 0]);
    expect(groupTransform(t, [0, 0, 0], [1, 0, 0], q0).map((v) => +v.toFixed(9))).toEqual([1, 0, 0]);
  });

  it('twin part names: a standalone l/r letter swapped', () => {
    expect(mirrorPartNames('etk800_door_L')).toEqual(['etk800_door_R']);
    expect(mirrorPartNames('fender_l')).toEqual(['fender_r']);
    expect(mirrorPartNames('l_mirror_x')).toEqual(['r_mirror_x']);
    expect(mirrorPartNames('etk800_lightbar')).toEqual([]);
    expect(mirrorPartNames('etk800_politi_spotlight')).toEqual([]);
  });
});
