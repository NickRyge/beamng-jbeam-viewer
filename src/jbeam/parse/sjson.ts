/**
 * SJSON parser that matches BeamNG's JSON reader (the format of .jbeam, .pc, materials.json …).
 *
 * The reference implementation is the game's `lua/common/ljson.lua` (the runtime uses a LuaJIT
 * string.buffer port of it). The rules we mirror:
 *  - Commas are whitespace, anywhere and any number of them, so "missing" or trailing commas never matter.
 *  - Comments: `// line` and `/* block *\/`. A nested `/*` inside a block comment is an error.
 *    An unterminated block comment silently runs to EOF.
 *  - Keys may be quoted or unquoted ([A-Za-z0-9_]+). The separator is `:` or `=`.
 *  - The root may be `{...}`, `[...]`, or an implicit object (bare `key: value` pairs to EOF).
 *  - Anything after the root value is ignored by the game (we warn).
 *  - Numbers: optional sign, digits, optional fraction (`-.5` is OK, but `.5` with no sign is not),
 *    exponent, `1#INF00`, `Infinity`, `-Infinity`.
 *  - Strings: escapes \t \n \f \r \b \" \\ (plus the game's odd \<newline>, \9, \0). Unknown escapes
 *    such as \u or \/ are kept literally, backslash included.
 *  - `null` in an object deletes the key (it's a Lua table). In an array it becomes a JS `null`
 *    (a hole in Lua).
 *  - Duplicate keys: the last one wins.
 *  - Any error makes the game reject the whole file. We stop there too, but return what was
 *    parsed so far plus the error.
 *
 * Positions are UTF-16 string offsets into the text (what VS Code uses). Use LineIndex to get line/col.
 */

export interface Span {
  start: number;
  end: number;
}

export interface ObjectSpans {
  kind: 'object';
  start: number;
  end: number;
  /** Per key: the key token and the value. */
  keys: Map<string, { key: Span; value: Span }>;
}

export interface ArraySpans {
  kind: 'array';
  start: number;
  end: number;
  /** Per element index. */
  items: Span[];
}

export type ContainerSpans = ObjectSpans | ArraySpans;

/** Side table from parsed objects/arrays to their source positions (values stay plain JS). */
export class SpanTable {
  private readonly map = new WeakMap<object, ContainerSpans>();
  get(container: object): ContainerSpans | undefined {
    return this.map.get(container);
  }
  set(container: object, spans: ContainerSpans): void {
    this.map.set(container, spans);
  }
}

export type Severity = 'error' | 'warning';

export interface ParseIssue {
  severity: Severity;
  message: string;
  offset: number;
}

export interface ParseOptions {
  /** Build the SpanTable (default true). Turn off for speed when positions aren't needed. */
  spans?: boolean;
}

export interface ParseResult {
  /** Root value. On error: whatever was built before the error (possibly undefined). */
  value: unknown;
  /** True when the game would reject this text. */
  failed: boolean;
  issues: ParseIssue[];
  spans: SpanTable;
}

export type JsonObject = { [key: string]: unknown };

class ParseFailure extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(message);
  }
}

const ESCAPES: Record<number, string> = {
  116: '\t', // t
  110: '\n', // n
  102: '\f', // f
  114: '\r', // r
  98: '\b', // b
  34: '"',
  92: '\\',
  10: '\n', // backslash + newline
  57: '\t', // '9' (game quirk)
  48: '\r', // '0' (game quirk)
};

const NUMBER_RE = /\d*(?:\.\d*)?/y;
const EXPONENT_RE = /[eE][-+0-9]*/y;

function setKey(obj: JsonObject, key: string, value: unknown): void {
  if (value === null) {
    delete obj[key]; // Lua: t[k] = nil
  } else if (key === '__proto__') {
    Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  } else {
    obj[key] = value;
  }
}

/** Cursor over the text. Shared by the full parser and the skim scanner. */
export class SjsonReader {
  i: number;
  readonly issues: ParseIssue[] = [];
  /** First container created at depth 0, kept for partial results on error. */
  root: unknown = undefined;
  private depth = 0;

  constructor(
    readonly s: string,
    start: number,
    readonly spans: SpanTable | null,
  ) {
    this.i = start;
  }

  fail(message: string, offset = this.i): never {
    throw new ParseFailure(message, offset);
  }

  warn(message: string, offset = this.i): void {
    this.issues.push({ severity: 'warning', message, offset });
  }

  /** Skip whitespace, commas and comments. Returns the char code at the cursor, or -1 at EOF. */
  ws(): number {
    const s = this.s;
    const len = s.length;
    let i = this.i;
    for (;;) {
      if (i >= len) {
        this.i = i;
        return -1;
      }
      const c = s.charCodeAt(i);
      if (c <= 32 || c === 44) {
        i++;
        continue;
      }
      if (c === 47) {
        const n = s.charCodeAt(i + 1);
        if (n === 47) {
          i += 2;
          while (i < len) {
            const d = s.charCodeAt(i);
            if (d === 10 || d === 13) break;
            i++;
          }
          continue;
        }
        if (n === 42) {
          const end = s.indexOf('*/', i + 2);
          const nested = s.indexOf('/*', i + 2);
          if (nested >= 0 && (end < 0 || nested < end)) {
            this.fail("'/*' inside another '/*' comment is not permitted", nested);
          }
          i = end < 0 ? len : end + 2;
          continue;
        }
        this.fail('Invalid comment', i);
      }
      this.i = i;
      return c;
    }
  }

  value(): unknown {
    const c = this.ws();
    switch (c) {
      case 123:
        return this.object();
      case 91:
        return this.array();
      case 34:
        return this.string();
      case 116:
        return this.word('true', true);
      case 102:
        return this.word('false', false);
      case 110:
        return this.word('null', null);
      case 73:
        return this.word('Infinity', Infinity);
      case 45: // -
        if (this.s.charCodeAt(this.i + 1) === 73) {
          this.i++;
          return -(this.word('Infinity', Infinity) as number);
        }
        return this.number();
      case 43: // +
        return this.number();
      case -1:
        return this.fail('Unexpected end of input');
      default:
        if (c >= 48 && c <= 57) return this.number();
        return this.fail(`Unexpected character '${String.fromCharCode(c)}'`);
    }
  }

  private word<T>(w: string, v: T): T {
    if (!this.s.startsWith(w, this.i)) this.fail(`Error reading value: ${w}`);
    this.i += w.length;
    return v;
  }

  private number(): number {
    const s = this.s;
    const start = this.i;
    let i = start;
    const sign = s.charCodeAt(i);
    if (sign === 43 || sign === 45) i++;
    if (s.startsWith('1#INF00', i)) {
      // MSVC-style infinity, accepted by the game
      this.i = i + 7;
      return sign === 45 ? -Infinity : Infinity;
    }
    NUMBER_RE.lastIndex = i;
    NUMBER_RE.exec(s);
    i = NUMBER_RE.lastIndex;
    const e = s.charCodeAt(i);
    if (e === 101 || e === 69) {
      EXPONENT_RE.lastIndex = i;
      EXPONENT_RE.exec(s);
      i = EXPONENT_RE.lastIndex;
    }
    const text = s.slice(start, i);
    this.i = i;
    const digits = text.replace(/^[+-]/, '');
    if (digits === '' || digits === '.') {
      // the game reads this as 0
      this.warn(`Number '${text}' has no digits (the game reads it as 0)`, start);
      return sign === 45 ? -0 : 0;
    }
    const n = Number(text.startsWith('+') ? text.slice(1) : text);
    if (Number.isNaN(n)) this.fail(`Invalid number: '${text}'`, start);
    return n;
  }

  string(): string {
    const s = this.s;
    const start = this.i;
    let i = start + 1;
    // fast path: no escapes
    const q = s.indexOf('"', i);
    const b = s.indexOf('\\', i);
    if (q >= 0 && (b < 0 || b > q)) {
      this.i = q + 1;
      return s.slice(i, q);
    }
    let out = '';
    let chunk = i;
    for (;;) {
      if (i >= s.length) this.fail('String not having an end-quote', start);
      const c = s.charCodeAt(i);
      if (c === 34) break;
      if (c === 92) {
        out += s.slice(chunk, i);
        const mapped = ESCAPES[s.charCodeAt(i + 1)];
        if (mapped !== undefined) {
          out += mapped;
          i += 2;
        } else {
          out += '\\';
          i += 1;
        }
        chunk = i;
        continue;
      }
      i++;
    }
    out += s.slice(chunk, i);
    this.i = i + 1;
    return out;
  }

  /** Read an object key at the cursor (c = current char code). */
  key(c: number): string {
    if (c === 34) return this.string();
    const s = this.s;
    const start = this.i;
    let i = start;
    for (;;) {
      const ch = s.charCodeAt(i);
      if ((ch >= 97 && ch <= 122) || (ch >= 65 && ch <= 90) || (ch >= 48 && ch <= 57) || ch === 95) i++;
      else break;
    }
    if (i === start) this.fail(`Expected dictionary key, found '${String.fromCharCode(c)}'`);
    this.i = i;
    return s.slice(start, i);
  }

  /** After a key: expect ':' or '=' and step over it. */
  separator(key: string): void {
    const c = this.ws();
    if (c !== 58 && c !== 61) {
      this.fail(`Expected ':' or '=' after key "${key}"${c < 0 ? '' : `, found '${String.fromCharCode(c)}'`}`);
    }
    this.i++;
  }

  object(): JsonObject {
    const start = this.i;
    this.i++;
    const obj: JsonObject = {};
    if (this.depth === 0 && this.root === undefined) this.root = obj;
    this.depth++;
    const keys = this.spans ? new Map<string, { key: Span; value: Span }>() : null;
    try {
      for (;;) {
        const c = this.ws();
        if (c === 125) {
          this.i++;
          break;
        }
        if (c < 0) this.fail('Unterminated object (missing })', start);
        this.member(obj, c, keys);
      }
    } finally {
      this.depth--;
    }
    this.spans?.set(obj, { kind: 'object', start, end: this.i, keys: keys! });
    return obj;
  }

  /** One `key: value` pair into obj. */
  member(obj: JsonObject, c: number, keys: Map<string, { key: Span; value: Span }> | null): void {
    const keyStart = this.i;
    const key = this.key(c);
    const keyEnd = this.i;
    this.separator(key);
    this.ws();
    const vStart = this.i;
    const v = this.value();
    setKey(obj, key, v);
    if (keys) {
      if (v === null) keys.delete(key);
      else keys.set(key, { key: { start: keyStart, end: keyEnd }, value: { start: vStart, end: this.i } });
    }
  }

  array(): unknown[] {
    const start = this.i;
    this.i++;
    const arr: unknown[] = [];
    if (this.depth === 0 && this.root === undefined) this.root = arr;
    this.depth++;
    const items: Span[] | null = this.spans ? [] : null;
    try {
      for (;;) {
        const c = this.ws();
        if (c === 93) {
          this.i++;
          break;
        }
        if (c < 0) this.fail('Unterminated array (missing ])', start);
        const vStart = this.i;
        arr.push(this.value());
        items?.push({ start: vStart, end: this.i });
      }
    } finally {
      this.depth--;
    }
    this.spans?.set(arr, { kind: 'array', start, end: this.i, items: items! });
    return arr;
  }

  /** The implicit root object: `key: value` pairs until EOF. */
  implicitRoot(): JsonObject {
    const start = this.i;
    const obj: JsonObject = {};
    this.root = obj;
    const keys = this.spans ? new Map<string, { key: Span; value: Span }>() : null;
    for (;;) {
      const c = this.ws();
      if (c < 0) break;
      this.member(obj, c, keys);
    }
    this.spans?.set(obj, { kind: 'object', start, end: this.i, keys: keys! });
    return obj;
  }

  /** Skip one value without building it (for the skim scanner). */
  skipValue(): void {
    const c = this.ws();
    if (c === 123) {
      const start = this.i++;
      for (;;) {
        const d = this.ws();
        if (d === 125) {
          this.i++;
          return;
        }
        if (d < 0) this.fail('Unterminated object (missing })', start);
        const key = this.key(d);
        this.separator(key);
        this.skipValue();
      }
    }
    if (c === 91) {
      const start = this.i++;
      for (;;) {
        const d = this.ws();
        if (d === 93) {
          this.i++;
          return;
        }
        if (d < 0) this.fail('Unterminated array (missing ])', start);
        this.skipValue();
      }
    }
    this.value();
  }
}

/** Strip a UTF-8 BOM if present. Returns the offset of the first real character (0 or 1). */
export function bomOffset(text: string): number {
  return text.charCodeAt(0) === 0xfeff ? 1 : 0;
}

function finish(r: SjsonReader, value: unknown, failed: boolean): ParseResult {
  return { value, failed, issues: r.issues, spans: r.spans ?? new SpanTable() };
}

/** Parse a whole file the way the game does. Never throws. */
export function parseSjson(text: string, opts: ParseOptions = {}): ParseResult {
  const r = new SjsonReader(text, bomOffset(text), opts.spans === false ? null : new SpanTable());
  try {
    const c = r.ws();
    let value: unknown;
    if (c === 123 || c === 91) {
      value = r.value();
      if (r.ws() >= 0) r.warn('Content after the root value is ignored by the game');
    } else if (c < 0) {
      value = {};
    } else {
      value = r.implicitRoot();
    }
    return finish(r, value, false);
  } catch (e) {
    if (!(e instanceof ParseFailure)) throw e;
    r.issues.push({ severity: 'error', message: e.message, offset: e.offset });
    return finish(r, r.root, true);
  }
}

/**
 * Parse one value that starts at `start` (e.g. a part body whose span came from the skim index).
 * Span offsets stay file-relative. Never throws.
 */
export function parseSjsonAt(text: string, start: number, opts: ParseOptions = {}): ParseResult {
  const r = new SjsonReader(text, start, opts.spans === false ? null : new SpanTable());
  try {
    return finish(r, r.value(), false);
  } catch (e) {
    if (!(e instanceof ParseFailure)) throw e;
    r.issues.push({ severity: 'error', message: e.message, offset: e.offset });
    return finish(r, r.root, true);
  }
}

export function isParseFailure(e: unknown): e is ParseFailure {
  return e instanceof ParseFailure;
}
