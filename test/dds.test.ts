import { describe, expect, it } from 'vitest';
import { parseDds } from '../src/texture/dds';

/** Build a minimal DDS: legacy FourCC or DX10 header + mip data filled with the level index. */
function makeDds(opts: { w: number; h: number; mips: number; fourcc?: string; dxgi?: number; blockBytes: number }): Uint8Array {
  const levels: number[] = [];
  let w = opts.w;
  let h = opts.h;
  for (let i = 0; i < opts.mips; i++) {
    levels.push(Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * opts.blockBytes);
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  const headerSize = opts.dxgi !== undefined ? 148 : 128;
  const buf = new Uint8Array(headerSize + levels.reduce((a, b) => a + b, 0));
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, 0x20534444, true);
  dv.setUint32(4, 124, true);
  dv.setUint32(12, opts.h, true);
  dv.setUint32(16, opts.w, true);
  dv.setUint32(28, opts.mips, true);
  dv.setUint32(80, 0x4, true);
  const cc = opts.dxgi !== undefined ? 'DX10' : opts.fourcc!;
  for (let i = 0; i < 4; i++) buf[84 + i] = cc.charCodeAt(i);
  if (opts.dxgi !== undefined) dv.setUint32(128, opts.dxgi, true);
  let o = headerSize;
  levels.forEach((n, i) => {
    buf.fill(i, o, o + n);
    o += n;
  });
  return buf;
}

describe('parseDds', () => {
  it('reads a DXT1 mip chain', () => {
    const t = parseDds(makeDds({ w: 16, h: 8, mips: 5, fourcc: 'DXT1', blockBytes: 8 }));
    expect(t).toMatchObject({ format: 'bc1', srgb: false, width: 16, height: 8, completeChain: true });
    expect(t.mips.map((m) => m.length)).toEqual([64, 16, 8, 8, 8]);
    expect(t.mips[2]![0]).toBe(2);
  });

  it('reads DX10 BC7 sRGB and caps the size by dropping top mips', () => {
    const t = parseDds(makeDds({ w: 64, h: 64, mips: 7, dxgi: 99, blockBytes: 16 }), 16);
    expect(t).toMatchObject({ format: 'bc7', srgb: true, width: 16, height: 16, completeChain: true });
    expect(t.mips[0]![0]).toBe(2); // level 2 of the original is now level 0
  });

  it('flags an incomplete chain and maps ATI2 to BC5', () => {
    const t = parseDds(makeDds({ w: 32, h: 32, mips: 1, fourcc: 'ATI2', blockBytes: 16 }));
    expect(t.format).toBe('bc5');
    expect(t.completeChain).toBe(false);
  });

  it('rejects non-DDS data', () => {
    expect(() => parseDds(new Uint8Array(200))).toThrow(/Not a DDS/);
  });
});
