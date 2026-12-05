import { describe, expect, it } from 'vitest';
import { ANY_PART, pairOf, pairPartners, parsePartPairs, setPair } from '../src/skin/partPairs';

const parts = new Set(['door_FL', 'door_FR', 'door_RL', 'door_RR', 'body', 'mirror_left_cap', 'mirror_cap_r']);

describe('part pairs (M4)', () => {
  it('automatic: by name when the car has that part, else by shape', () => {
    expect(pairOf({}, parts, 'door_FL')).toEqual({ source: 'name', partner: 'door_FR' });
    expect(pairOf({}, parts, 'body')).toEqual({ source: 'shape' });
    // "mirror_left_cap" names "mirror_right_cap", which this car doesn't have
    expect(pairOf({}, parts, 'mirror_left_cap')).toEqual({ source: 'shape' });
    expect(pairPartners({}, parts)('door_FL')).toEqual(['door_FR']);
    expect(pairPartners({}, parts)('mirror_left_cap')).toEqual([]);
  });

  it('a fix goes both ways and lets the old partners go', () => {
    let p = setPair({}, 'mirror_left_cap', 'mirror_cap_r');
    expect(p).toEqual({ mirror_left_cap: 'mirror_cap_r', mirror_cap_r: 'mirror_left_cap' });
    expect(pairOf(p, parts, 'mirror_cap_r')).toEqual({ source: 'yours', partner: 'mirror_left_cap' });
    // re-pair one side: the other side's old pair goes
    p = setPair(p, 'mirror_left_cap', 'door_FR');
    expect(p).toEqual({ mirror_left_cap: 'door_FR', door_FR: 'mirror_left_cap' });
    // back to automatic: both sides
    p = setPair(p, 'door_FR', undefined);
    expect(p).toEqual({});
  });

  it('itself and any part stay one-sided', () => {
    let p = setPair({}, 'body', 'body');
    expect(p).toEqual({ body: 'body' });
    expect(pairPartners(p, parts)('body')).toEqual(['body']);
    p = setPair(p, 'door_RL', ANY_PART);
    expect(pairPartners(p, parts)('door_RL')).toEqual([]);
    expect(pairOf(p, parts, 'door_RL')).toEqual({ source: 'yours', partner: undefined });
    // door_RR still goes by name
    expect(pairOf(p, parts, 'door_RR')).toEqual({ source: 'name', partner: 'door_RL' });
  });

  it('stored values are checked', () => {
    expect(parsePartPairs({ etk800: { a: 'b', c: 3, '': 'x' }, vivace: {}, bad: [1], x: 'y' })).toEqual({ etk800: { a: 'b' } });
    expect(parsePartPairs(undefined)).toEqual({});
    expect(parsePartPairs([1, 2])).toEqual({});
  });
});
