/**
 * Safe evaluator for jbeam `$=` expressions (port of lua/common/jbeam/expressionParser.lua).
 *
 * The game strips "$=", replaces every "$" with "var_", and runs the result as a Lua expression in a
 * sandbox that holds math.* (flattened: `floor`, not `math.floor`), round, square, clamp,
 * smoothstep, smootherstep, smoothmin, sign, case, concat, var/var_ and print. Unknown identifiers
 * `var_x` read variable `$x`. We implement a Lua 5.1 expression interpreter with the same
 * environment. No eval, no host access.
 */

export type LuaValue = undefined | null | boolean | number | string | LuaFunction | LuaTable;
export type LuaFunction = (...args: LuaValue[]) => LuaValue;
export type LuaTable = { [k: string]: LuaValue } | LuaValue[];

/** Variables as the game passes them: "$name" -> value, or a variable record whose `.val` is the value. */
export type VarMap = Record<string, unknown>;

export class ExprError extends Error {}

// ---------- tokenizer ----------
type Tok =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'name'; v: string }
  | { t: 'op'; v: string }
  | { t: 'eof' };

const KEYWORDS = new Set(['and', 'or', 'not', 'nil', 'true', 'false']);
const OPS3 = ['...'];
const OPS2 = ['==', '~=', '<=', '>=', '..'];
const OPS1 = '+-*/%^#<>(){}[],.;:';

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (src.startsWith('--', i)) throw new ExprError('Comments are not allowed in expressions');
    const num = /^(0[xX][0-9a-fA-F]+|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/.exec(src.slice(i));
    if (num) {
      toks.push({ t: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\') {
          const e = src[j + 1];
          s += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : (e ?? '');
          j += 2;
        } else s += src[j++];
      }
      if (j >= src.length) throw new ExprError('Unfinished string');
      toks.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (name) {
      toks.push(KEYWORDS.has(name[0]) ? { t: 'op', v: name[0] } : { t: 'name', v: name[0] });
      i += name[0].length;
      continue;
    }
    const op = OPS3.find((o) => src.startsWith(o, i)) ?? OPS2.find((o) => src.startsWith(o, i)) ?? (OPS1.includes(c) ? c : undefined);
    if (!op) throw new ExprError(`Unexpected symbol '${c}'`);
    toks.push({ t: 'op', v: op });
    i += op.length;
  }
  toks.push({ t: 'eof' });
  return toks;
}

// ---------- AST ----------
type Node =
  | { k: 'lit'; v: LuaValue }
  | { k: 'name'; v: string }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'un'; op: string; a: Node }
  | { k: 'call'; f: Node; args: Node[] }
  | { k: 'index'; o: Node; key: Node }
  | { k: 'table'; items: Array<{ key?: Node; v: Node }> };

// Lua 5.1 precedence: [left, right] binding powers
const BINARY: Record<string, [number, number]> = {
  or: [1, 1],
  and: [2, 2],
  '<': [3, 3],
  '>': [3, 3],
  '<=': [3, 3],
  '>=': [3, 3],
  '~=': [3, 3],
  '==': [3, 3],
  '..': [5, 4], // right assoc
  '+': [6, 6],
  '-': [6, 6],
  '*': [7, 7],
  '/': [7, 7],
  '%': [7, 7],
  '^': [10, 9], // right assoc, binds tighter than unary
};
const UNARY_PRIORITY = 8;

class Parser {
  private p = 0;
  constructor(private readonly toks: Tok[]) {}

  private peek(): Tok {
    return this.toks[this.p]!;
  }
  private next(): Tok {
    return this.toks[this.p++]!;
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return t.t === 'op' && t.v === v;
  }
  private expect(v: string): void {
    if (!this.isOp(v)) throw new ExprError(`'${v}' expected`);
    this.p++;
  }

  parseAll(): Node {
    const n = this.expr(0);
    if (this.peek().t !== 'eof') throw new ExprError('Unexpected tokens after expression');
    return n;
  }

  private expr(limit: number): Node {
    let left: Node;
    const t = this.peek();
    if (t.t === 'op' && (t.v === 'not' || t.v === '-' || t.v === '#')) {
      this.p++;
      left = { k: 'un', op: t.v, a: this.expr(UNARY_PRIORITY) };
    } else {
      left = this.simple();
    }
    for (;;) {
      const o = this.peek();
      if (o.t !== 'op') break;
      const bp = BINARY[o.v];
      if (!bp || bp[0] <= limit) break;
      this.p++;
      left = { k: 'bin', op: o.v, a: left, b: this.expr(bp[1]) };
    }
    return left;
  }

  private simple(): Node {
    const t = this.next();
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'op') {
      if (t.v === 'nil') return { k: 'lit', v: undefined };
      if (t.v === 'true') return { k: 'lit', v: true };
      if (t.v === 'false') return { k: 'lit', v: false };
      if (t.v === '{') return this.table();
      if (t.v === '(') {
        const e = this.expr(0);
        this.expect(')');
        return this.suffixes(e);
      }
    }
    if (t.t === 'name') return this.suffixes({ k: 'name', v: t.v });
    throw new ExprError('Unexpected symbol in expression');
  }

  private suffixes(base: Node): Node {
    let n = base;
    for (;;) {
      if (this.isOp('(')) {
        this.p++;
        const args: Node[] = [];
        if (!this.isOp(')')) {
          do args.push(this.expr(0));
          while (this.isOp(',') && this.next());
        }
        this.expect(')');
        n = { k: 'call', f: n, args };
      } else if (this.isOp('.')) {
        this.p++;
        const name = this.next();
        if (name.t !== 'name') throw new ExprError('Name expected after "."');
        n = { k: 'index', o: n, key: { k: 'lit', v: name.v } };
      } else if (this.isOp('[')) {
        this.p++;
        const key = this.expr(0);
        this.expect(']');
        n = { k: 'index', o: n, key };
      } else if (this.peek().t === 'str') {
        n = { k: 'call', f: n, args: [{ k: 'lit', v: (this.next() as { v: string }).v }] };
      } else return n;
    }
  }

  private table(): Node {
    const items: Array<{ key?: Node; v: Node }> = [];
    while (!this.isOp('}')) {
      const t = this.peek();
      if (t.t === 'name' && this.toks[this.p + 1]?.t === 'op' && (this.toks[this.p + 1] as { v: string }).v === '=') {
        this.p += 2;
        items.push({ key: { k: 'lit', v: t.v }, v: this.expr(0) });
      } else if (this.isOp('[')) {
        this.p++;
        const key = this.expr(0);
        this.expect(']');
        this.expect('=');
        items.push({ key, v: this.expr(0) });
      } else items.push({ v: this.expr(0) });
      if (this.isOp(',') || this.isOp(';')) this.p++;
      else break;
    }
    this.expect('}');
    return { k: 'table', items };
  }
}

// ---------- Lua semantics ----------
export function luaTruthy(v: LuaValue): boolean {
  return v !== undefined && v !== null && v !== false;
}

function typeName(v: LuaValue): string {
  if (v === undefined || v === null) return 'nil';
  if (typeof v === 'function') return 'function';
  if (typeof v === 'object') return 'table';
  return typeof v;
}

function toNumber(v: LuaValue, op: string): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const n = Number(v.trim());
    if (v.trim() !== '' && !Number.isNaN(n)) return n;
  }
  throw new ExprError(`attempt to perform arithmetic (${op}) on a ${typeName(v)} value`);
}

/** Lua tostring for numbers (LuaJIT: integers without ".0", otherwise %.14g). */
export function luaNumberToString(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  if (n === Infinity) return 'inf';
  if (n === -Infinity) return '-inf';
  if (Number.isNaN(n)) return 'nan';
  return String(Number(n.toPrecision(14)));
}

function toConcat(v: LuaValue): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return luaNumberToString(v);
  throw new ExprError(`attempt to concatenate a ${typeName(v)} value`);
}

function compare(op: string, a: LuaValue, b: LuaValue): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    return op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b;
  }
  throw new ExprError(`attempt to compare ${typeName(a)} with ${typeName(b)}`);
}

function index(o: LuaValue, key: LuaValue): LuaValue {
  if (o && typeof o === 'object') {
    if (Array.isArray(o)) return typeof key === 'number' ? o[key - 1] : undefined;
    return Object.prototype.hasOwnProperty.call(o, String(key)) ? (o as Record<string, LuaValue>)[String(key)] : undefined;
  }
  throw new ExprError(`attempt to index a ${typeName(o)} value`);
}

function unwrapVar(v: unknown): LuaValue {
  if (v && typeof v === 'object' && !Array.isArray(v) && 'val' in (v as object)) return (v as { val: LuaValue }).val;
  return v as LuaValue;
}

function buildContext(vars: VarMap): Record<string, LuaValue> {
  const m = Math;
  const n = (x: LuaValue, f = 'number') => toNumber(x, f);
  const ctx: Record<string, LuaValue> = {
    // math library, flattened like `for k,v in pairs(math) do c[k]=v end`
    abs: (x) => m.abs(n(x)),
    ceil: (x) => m.ceil(n(x)),
    floor: (x) => m.floor(n(x)),
    sqrt: (x) => m.sqrt(n(x)),
    sin: (x) => m.sin(n(x)),
    cos: (x) => m.cos(n(x)),
    tan: (x) => m.tan(n(x)),
    asin: (x) => m.asin(n(x)),
    acos: (x) => m.acos(n(x)),
    atan: (x) => m.atan(n(x)),
    atan2: (y, x) => m.atan2(n(y), n(x)),
    exp: (x) => m.exp(n(x)),
    log: (x, b) => (b === undefined ? m.log(n(x)) : m.log(n(x)) / m.log(n(b))),
    log10: (x) => m.log10(n(x)),
    pow: (a, b) => m.pow(n(a), n(b)),
    fmod: (a, b) => n(a) % n(b),
    deg: (x) => (n(x) * 180) / m.PI,
    rad: (x) => (n(x) * m.PI) / 180,
    min: (...a) => m.min(...a.map((x) => n(x))),
    max: (...a) => m.max(...a.map((x) => n(x))),
    huge: Infinity,
    pi: m.PI,
    // mathlib.lua helpers
    round: (x) => m.floor(n(x) + 0.5),
    square: (x) => n(x) * n(x),
    clamp: (x, lo, hi) => m.min(m.max(n(x), n(lo)), n(hi)),
    sign: (x) => m.max(m.min(n(x) * 1e200 * 1e200, 1), -1),
    smoothstep: (x) => {
      const v = m.min(m.max(n(x), 0), 1);
      return v * v * (3 - 2 * v);
    },
    smootherstep: (x) => {
      const v = n(x);
      return m.min(m.max(v * v * v * (v * (v * 6 - 15) + 10), 0), 1);
    },
    smoothmin: (a, b, k) => {
      const kk = k === undefined ? 0.1 : n(k);
      const h = m.max(m.min(0.5 + (n(b) - n(a)) / kk, 1), 0);
      return h * n(a) + (1 - h) * (n(b) - h * kk * 0.5);
    },
    case: (selector, ...args) => {
      let idx = 0;
      if (typeof selector === 'boolean') idx = selector ? 1 : 2;
      else if (typeof selector === 'number') idx = m.floor(selector);
      const v = args[idx - 1];
      return v !== undefined && v !== null ? v : args[args.length - 1];
    },
    concat: (t, sep) => (Array.isArray(t) ? t.map(toConcat).join(sep === undefined ? '' : toConcat(sep)) : undefined),
    var_var_: '$',
    var_: (v) => (v === undefined || v === null ? '$' : unwrapVar(vars['$' + toConcat(v)])),
    var: (v) => '$' + (v === undefined || v === null ? '' : toConcat(v)),
    print: (v) => v,
  };
  return ctx;
}

function evaluate(node: Node, ctx: Record<string, LuaValue>, vars: VarMap): LuaValue {
  switch (node.k) {
    case 'lit':
      return node.v;
    case 'name': {
      if (Object.prototype.hasOwnProperty.call(ctx, node.v)) return ctx[node.v];
      // __index: vars['$' .. key:sub(5)]
      return unwrapVar(vars['$' + node.v.slice(4)]);
    }
    case 'un': {
      const a = evaluate(node.a, ctx, vars);
      if (node.op === 'not') return !luaTruthy(a);
      if (node.op === '-') return -toNumber(a, 'unm');
      if (typeof a === 'string') return a.length;
      if (Array.isArray(a)) return a.length;
      throw new ExprError(`attempt to get length of a ${typeName(a)} value`);
    }
    case 'bin': {
      if (node.op === 'and') {
        const a = evaluate(node.a, ctx, vars);
        return luaTruthy(a) ? evaluate(node.b, ctx, vars) : a;
      }
      if (node.op === 'or') {
        const a = evaluate(node.a, ctx, vars);
        return luaTruthy(a) ? a : evaluate(node.b, ctx, vars);
      }
      const a = evaluate(node.a, ctx, vars);
      const b = evaluate(node.b, ctx, vars);
      switch (node.op) {
        case '+':
          return toNumber(a, 'add') + toNumber(b, 'add');
        case '-':
          return toNumber(a, 'sub') - toNumber(b, 'sub');
        case '*':
          return toNumber(a, 'mul') * toNumber(b, 'mul');
        case '/':
          return toNumber(a, 'div') / toNumber(b, 'div');
        case '%': {
          const x = toNumber(a, 'mod');
          const y = toNumber(b, 'mod');
          return x - Math.floor(x / y) * y;
        }
        case '^':
          return Math.pow(toNumber(a, 'pow'), toNumber(b, 'pow'));
        case '..':
          return toConcat(a) + toConcat(b);
        case '==':
          return (a ?? undefined) === (b ?? undefined);
        case '~=':
          return (a ?? undefined) !== (b ?? undefined);
        default:
          return compare(node.op, a, b);
      }
    }
    case 'call': {
      const f = evaluate(node.f, ctx, vars);
      if (typeof f !== 'function') throw new ExprError(`attempt to call a ${typeName(f)} value`);
      return f(...node.args.map((a) => evaluate(a, ctx, vars)));
    }
    case 'index':
      return index(evaluate(node.o, ctx, vars), evaluate(node.key, ctx, vars));
    case 'table': {
      const hasKeys = node.items.some((i) => i.key);
      if (!hasKeys) return node.items.map((i) => evaluate(i.v, ctx, vars));
      const t: Record<string, LuaValue> = {};
      let n = 1;
      for (const i of node.items) t[i.key ? String(evaluate(i.key, ctx, vars)) : String(n++)] = evaluate(i.v, ctx, vars);
      return t;
    }
  }
}

/**
 * Evaluate a "$=..." string. Throws ExprError on failure (Lua `parse`).
 * Use evaluateSafe for the game's `parseSafe` behaviour.
 */
export function evaluateExpression(expr: string, vars: VarMap): LuaValue {
  const body = expr.slice(2).replace(/\$/g, 'var_');
  if (/[^<>~=]=[^=]/.test(body)) throw new ExprError('Assignments are not supported inside expressions');
  const ast = new Parser(tokenize(body)).parseAll();
  return evaluate(ast, buildContext(vars), vars);
}

/** parseSafe: returns undefined (Lua nil) on any error, plus the error message. */
export function evaluateSafe(expr: string, vars: VarMap): { value: LuaValue; error?: string } {
  try {
    return { value: evaluateExpression(expr, vars) };
  } catch (e) {
    return { value: undefined, error: e instanceof Error ? e.message : String(e) };
  }
}
