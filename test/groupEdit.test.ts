import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { centre, groupTransform, mirrorPartner, mirrorX } from '../src/webview/groupEdit';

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
});
