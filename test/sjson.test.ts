import { describe, expect, it } from 'vitest';
import { LineIndex } from '../src/jbeam/parse/LineIndex';
import { parseSjson, parseSjsonAt, type ObjectSpans, type ArraySpans } from '../src/jbeam/parse/sjson';

const ok = (text: string) => {
  const r = parseSjson(text);
  expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
  expect(r.failed).toBe(false);
  return r.value;
};

describe('sjson grammar (mirrors lua/common/ljson.lua)', () => {
  it('parses standard JSON', () => {
    expect(ok('{"a": [1, 2.5, -3e2, true, false, "x"]}')).toEqual({ a: [1, 2.5, -300, true, false, 'x'] });
  });

  it('treats commas as whitespace (missing, trailing, repeated)', () => {
    expect(ok('{"a":[1 2 3,,] "b":{"c":1,},}')).toEqual({ a: [1, 2, 3], b: { c: 1 } });
  });

  it('supports // and /* */ comments everywhere', () => {
    const text = `// head
    { /* c */ "a" /* c */ : /* c */ 1 // tail
      "b": [ /* x */ 2, // y
      3 ] }`;
    expect(ok(text)).toEqual({ a: 1, b: [2, 3] });
  });

  it('rejects nested block comments like the game', () => {
    const r = parseSjson('{"a": /* x /* y */ 1}');
    expect(r.failed).toBe(true);
    expect(r.issues[0]!.message).toMatch(/inside another/);
  });

  it('accepts unquoted keys and = separators', () => {
    expect(ok('{a = 1, b_2: "x"}')).toEqual({ a: 1, b_2: 'x' });
  });

  it('accepts an implicit root object', () => {
    expect(ok('a: 1\nb = [1 2]')).toEqual({ a: 1, b: [1, 2] });
  });

  it('handles numbers: signs, -.5, exponent, infinities', () => {
    expect(ok('[+1, -2, -.5, 1e3, 1E-2, 1#INF00, -1#INF00, Infinity, -Infinity, 5.]')).toEqual([
      1, -2, -0.5, 1000, 0.01, Infinity, -Infinity, Infinity, -Infinity, 5,
    ]);
  });

  it('rejects a bare .5 like the game', () => {
    expect(parseSjson('[.5]').failed).toBe(true);
  });

  it('decodes game escapes and keeps unknown escapes literally', () => {
    // built with plain escapes: the test transform rewrites \u sequences even inside String.raw
    expect(ok('["a\\tb", "q\\"q", "back\\\\slash", "\\u0041", "\\/"]')).toEqual([
      'a\tb',
      'q"q',
      'back\\slash',
      '\\u0041',
      '\\/',
    ]);
  });

  it('null deletes object keys; arrays keep null', () => {
    expect(ok('{"a": 1, "b": 2, "a": null, "c": [1, null]}')).toEqual({ b: 2, c: [1, null] });
  });

  it('duplicate keys: last wins', () => {
    expect(ok('{"a": 1, "a": 2}')).toEqual({ a: 2 });
  });

  it('warns about content after the root value', () => {
    const r = parseSjson('{"a":1} {"b":2}');
    expect(r.value).toEqual({ a: 1 });
    expect(r.issues[0]!.severity).toBe('warning');
  });

  it('strips a BOM', () => {
    expect(ok('﻿{"a":1}')).toEqual({ a: 1 });
  });

  it('returns a partial root and an error on bad input', () => {
    const r = parseSjson('{"good": {"x": 1}, "bad": [1, 2');
    expect(r.failed).toBe(true);
    expect((r.value as Record<string, unknown>).good).toEqual({ x: 1 });
    expect(r.issues[0]!.message).toMatch(/Unterminated array/);
  });

  it('reports missing separators with the key name', () => {
    const r = parseSjson('{"a" 1}');
    expect(r.issues[0]!.message).toMatch(/after key "a"/);
  });

  it('does not let __proto__ pollute prototypes', () => {
    const v = ok('{"__proto__": {"polluted": true}}') as Record<string, unknown>;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(v)).toEqual(['__proto__']);
  });
});

describe('spans and lines', () => {
  const text = '{\n  "part": {\n    "nodes": [\n      ["id", "posX"],\n      ["a", 1.5]\n    ]\n  }\n}';

  it('records object key/value spans and array item spans', () => {
    const r = parseSjson(text);
    const root = r.value as Record<string, Record<string, unknown[][]>>;
    const rootSpans = r.spans.get(root) as ObjectSpans;
    const partSpan = rootSpans.keys.get('part')!;
    expect(text.slice(partSpan.key.start, partSpan.key.end)).toBe('"part"');

    const nodes = root.part!.nodes!;
    const nodeSpans = r.spans.get(nodes) as ArraySpans;
    const row = nodeSpans.items[1]!;
    expect(text.slice(row.start, row.end)).toBe('["a", 1.5]');
    expect(new LineIndex(text).position(row.start)).toEqual({ line: 4, col: 6 });
  });

  it('parseSjsonAt keeps file-relative offsets', () => {
    const start = text.indexOf('{', 1);
    const r = parseSjsonAt(text, start);
    const part = r.value as Record<string, unknown[]>;
    const spans = r.spans.get(part) as ObjectSpans;
    expect(spans.start).toBe(start);
    expect(text.slice(spans.keys.get('nodes')!.key.start, spans.keys.get('nodes')!.key.end)).toBe('"nodes"');
  });

  it('LineIndex handles CRLF and CR', () => {
    const li = new LineIndex('a\r\nb\rc\nd');
    expect(li.position(3)).toEqual({ line: 1, col: 0 });
    expect(li.position(5)).toEqual({ line: 2, col: 0 });
    expect(li.position(7)).toEqual({ line: 3, col: 0 });
  });
});
