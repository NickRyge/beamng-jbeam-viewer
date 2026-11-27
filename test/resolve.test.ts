import { describe, expect, it } from 'vitest';
import { parsePc } from '../src/config/PcFile';
import { PartIndex } from '../src/jbeam/index/PartIndex';
import { loadVehicle } from '../src/jbeam/loadVehicle';
import { nodePosition } from '../src/jbeam/math/nodeTransform';
import { evaluateExpression, evaluateSafe } from '../src/jbeam/resolve/expression';
import { processTable } from '../src/jbeam/resolve/tableSchema';
import { VirtualFS } from '../src/vfs/VirtualFS';
import { MemorySource } from './helpers/MemorySource';

describe('expression ($=)', () => {
  const vars = { $len: { val: 2 }, $name: 'abc', $flag: true };
  const ev = (e: string) => evaluateExpression(e, vars);

  it('arithmetic with Lua precedence', () => {
    expect(ev('$=1 + 2 * 3')).toBe(7);
    expect(ev('$=-2^2')).toBe(-4);
    expect(ev('$=2^3^2')).toBe(512);
    expect(ev('$=7 % 3')).toBe(1);
    expect(ev('$=-7 % 3')).toBe(2);
    expect(ev('$=$len * 1.5')).toBe(3);
  });

  it('strings, concat and comparisons', () => {
    expect(ev("$='a' .. 'b' .. 1")).toBe('ab1');
    expect(ev("$=$name .. '_x'")).toBe('abc_x');
    expect(ev('$=$len > 1 and 10 or 20')).toBe(10);
    expect(ev("$=$flag ~= true and 'x' or 'y'")).toBe('y');
    expect(ev('$=not nil')).toBe(true);
  });

  it('sandbox functions', () => {
    expect(ev('$=floor(2.7) + ceil(0.1) + abs(-1)')).toBe(4);
    expect(ev('$=clamp(5, 0, 3)')).toBe(3);
    expect(ev('$=round(2.5)')).toBe(3);
    expect(ev("$=case(2, 'a', 'b', 'c')")).toBe('b');
    expect(ev("$=case(9, 'a', 'b', 'c')")).toBe('c');
    expect(ev('$=min(3, 1, 2)')).toBe(1);
    expect(ev('$=pi > 3')).toBe(true);
  });

  it('rejects assignments and reports errors safely', () => {
    expect(evaluateSafe('$=$len = 3', vars).error).toMatch(/Assignments/);
    expect(evaluateSafe('$=$missing + 1', vars).error).toMatch(/arithmetic/);
    expect(evaluateSafe('$=math.floor(1)', vars).error).toMatch(/index a nil/); // math.* is flattened in the game
  });
});

describe('tableSchema', () => {
  it('headers, scope + row modifiers, ids, disable', () => {
    const rows = processTable(
      [
        ['id', 'posX', 'posY', 'posZ'],
        { group: 'a' },
        ['n1', 0, 0, 0, { nodeWeight: 3 }],
        { disable: true },
        ['skip', 1, 1, 1],
        { disable: '' },
        ['n2', 1, 2, 3],
      ],
      { scaleX: 1 },
    )!;
    expect([...rows.keys()]).toEqual(['n1', 'n2']);
    expect(rows.get('n1')).toMatchObject({ name: 'n1', posX: 0, group: 'a', nodeWeight: 3, scaleX: 1 });
    expect(rows.get('n2')!.nodeWeight).toBeUndefined();
  });

  it('a nil cell cuts the row short (Lua ipairs)', () => {
    const rows = processTable([['id', 'posX', 'posY'], ['n', undefined, 5]], {})!;
    expect(rows.get('n')).toEqual({ name: 'n' });
  });
});

describe('nodeTransform', () => {
  it('offset mirrors X by node side, move does not', () => {
    const off = { nodeOffset: { x: 0.5, y: 0.1, z: 0 } };
    expect(nodePosition(off, 1, 0, 0)).toEqual([1.5, 0.1, 0]);
    expect(nodePosition(off, -1, 0, 0)).toEqual([-1.5, 0.1, 0]);
    expect(nodePosition(off, 0, 0, 0)).toEqual([0, 0.1, 0]);
    expect(nodePosition({ nodeMove: { x: 0.5, y: 0, z: 0 } }, -1, 0, 0)).toEqual([-0.5, 0, 0]);
    expect(nodePosition({ nodeOffset: '' }, 1, 2, 3)).toEqual([1, 2, 3]);
    expect(nodePosition({ nodeOffset: { x: 1, y: 0, z: 0 }, ignoreNodeOffset: true }, 1, 0, 0)).toEqual([1, 0, 0]);
  });

  it('numbered ops stack', () => {
    const p = nodePosition({ nodeMove: { x: 1, y: 0, z: 0 }, nodeMove2: { x: 0, y: 1, z: 0 } }, 0, 0, 0);
    expect(p).toEqual([1, 1, 0]);
  });

  it('nodeRotate keeps distance from pivot', () => {
    const [x, y, z] = nodePosition({ nodeRotate: { x: 0, y: 0, z: 90 } }, 1, 0, 0);
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 10);
    expect(Math.abs(x)).toBeLessThan(1e-9);
  });
});

const HEADER_VARS = ['name', 'type', 'unit', 'category', 'default', 'min', 'max', 'title', 'description'];

const CAR = {
  car: {
    information: { name: 'Car' },
    slotType: 'main',
    variables: [HEADER_VARS, ['$len', 'range', 'm', 'c', 1, 0, 2, 'Len', '']],
    slots: [
      ['type', 'default', 'description'],
      ['car_wheel', 'wheel_a', 'Wheel', { nodeOffset: { x: 0.5, y: 0, z: 0 } }],
      ['car_extra', '', 'Extra'],
    ],
    nodes: [['id', 'posX', 'posY', 'posZ'], ['c1', 0, 0, 0], ['c2', 1, '$len', 0]],
    beams: [['id1:', 'id2:'], ['c1', 'c2']],
  },
  wheel_a: {
    information: { name: 'Wheel A' },
    slotType: 'car_wheel',
    nodes: [['id', 'posX', 'posY', 'posZ'], ['w1', 0.2, 0, 0], ['w2', -0.2, 0, '$=$len*2']],
    beams: [['id1:', 'id2:'], ['w1', 'c1']],
  },
  wheel_b: {
    information: { name: 'Wheel B' },
    slotType: 'car_wheel',
    nodes: [['id', 'posX', 'posY', 'posZ'], ['wb', 0, 0, 0]],
  },
  extra_a: {
    information: { name: 'Extra' },
    slotType: 'car_extra',
    nodes: [['id', 'posX', 'posY', 'posZ'], ['e1', 0, 0, 1]],
  },
};

function carIndex(): PartIndex {
  return new PartIndex(new VirtualFS([new MemorySource('game', 'game', 0, { 'vehicles/car/car.jbeam': JSON.stringify(CAR) })]));
}

describe('loadVehicle (fixture car)', () => {
  it('slot defaults, variables, nodeOffset, part origins', async () => {
    const v = await loadVehicle(carIndex(), 'car', {});
    const n = v.assembled!.nodes;
    expect([...n.keys()].sort()).toEqual(['c1', 'c2', 'w1', 'w2']);
    expect(n.get('c2')!.pos).toEqual([1, 1, 0]);
    expect(n.get('w1')!.pos).toEqual([0.7, 0, 0]);
    expect(n.get('w2')!.pos[0]).toBeCloseTo(-0.7);
    expect(n.get('w2')!.pos[2]).toBe(2);
    expect(n.get('w1')!.partOrigin).toBe('wheel_a');
    expect(n.get('c1')!.partOrigin).toBe('car');
    expect(n.get('w1')!.src?.vpath).toBe('/vehicles/car/car.jbeam');
    expect(v.assembled!.beams).toHaveLength(2);
    expect(v.tree!.children.map((c) => [c.id, c.chosenPartName, c.decisionMethod])).toEqual([
      ['car_wheel', 'wheel_a', 'default'],
      ['car_extra', '', 'default-empty'],
    ]);
    expect(v.diagnostics.list.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('.pc parts and vars override defaults', async () => {
    const pc = parsePc(JSON.stringify({ format: 2, parts: { car_wheel: 'wheel_b', car_extra: 'extra_a' }, vars: { $len: 1.5 } })).config;
    const v = await loadVehicle(carIndex(), 'car', pc);
    const n = v.assembled!.nodes;
    expect(n.has('w1')).toBe(false);
    expect(n.get('wb')!.pos).toEqual([0, 0, 0]); // centre node: no X offset
    expect(n.get('e1')!.partOrigin).toBe('extra_a');
    expect(n.get('c2')!.pos[1]).toBe(1.5);
    expect(v.variables.$len!.val).toBe(1.5);
  });

  it('wrong slot type falls back to the default; "none" empties a slot; vars clamp', async () => {
    const pc = parsePc(JSON.stringify({ parts: { car_wheel: 'extra_a', car_extra: 'none' }, vars: { $len: 99 } })).config;
    const v = await loadVehicle(carIndex(), 'car', pc);
    expect(v.tree!.children[0]!.chosenPartName).toBe('wheel_a');
    expect(v.diagnostics.list.some((d) => /does not fit slot "car_wheel"/.test(d.message))).toBe(true);
    expect(v.tree!.children[1]!.decisionMethod).toBe('user-empty');
    expect(v.variables.$len!.val).toBe(2);
  });
});
