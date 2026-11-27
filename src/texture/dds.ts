/**
 * DDS container parser (legacy FourCC + DX10 header). Returns the block-compressed mip chain
 * as-is so the webview can upload it straight to the GPU (no CPU decode for BCn).
 *
 * Formats seen in vanilla vehicles: DXT1, DXT5, ATI2/BC5U, BC4U, DX10 BC7 (sRGB and linear).
 */
export type DdsFormat = 'bc1' | 'bc2' | 'bc3' | 'bc4' | 'bc5' | 'bc7' | 'rgba8' | 'bgra8';

export interface DdsTexture {
  format: DdsFormat;
  /** True when the file says the data is sRGB (DX10 *_SRGB formats). */
  srgb: boolean;
  width: number;
  height: number;
  /** Mip levels, largest first. */
  mips: Uint8Array[];
  /** Whether mips go all the way down to 1x1 (WebGL needs a complete chain for mipmapping). */
  completeChain: boolean;
}

export class DdsError extends Error {}

const BLOCK_BYTES: Record<DdsFormat, number> = { bc1: 8, bc2: 16, bc3: 16, bc4: 8, bc5: 16, bc7: 16, rgba8: 0, bgra8: 0 };

function fourCC(s: string): number {
  return s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24);
}

const FOURCC: Record<number, DdsFormat> = {
  [fourCC('DXT1')]: 'bc1',
  [fourCC('DXT2')]: 'bc2',
  [fourCC('DXT3')]: 'bc2',
  [fourCC('DXT4')]: 'bc3',
  [fourCC('DXT5')]: 'bc3',
  [fourCC('ATI1')]: 'bc4',
  [fourCC('BC4U')]: 'bc4',
  [fourCC('ATI2')]: 'bc5',
  [fourCC('BC5U')]: 'bc5',
};

/** DXGI_FORMAT -> [format, srgb] */
const DXGI: Record<number, [DdsFormat, boolean]> = {
  28: ['rgba8', false],
  29: ['rgba8', true],
  71: ['bc1', false],
  72: ['bc1', true],
  74: ['bc2', false],
  75: ['bc2', true],
  77: ['bc3', false],
  78: ['bc3', true],
  80: ['bc4', false],
  83: ['bc5', false],
  87: ['bgra8', false],
  91: ['bgra8', true],
  98: ['bc7', false],
  99: ['bc7', true],
};

function levelSize(format: DdsFormat, w: number, h: number): number {
  const bb = BLOCK_BYTES[format];
  if (bb) return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * bb;
  return w * h * 4;
}

/**
 * @param maxSize drop leading mips until width and height are <= maxSize (keeps payloads small).
 */
export function parseDds(buf: Uint8Array, maxSize = 2048): DdsTexture {
  if (buf.length < 128) throw new DdsError('File too small for a DDS header');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x20534444) throw new DdsError('Not a DDS file');
  let height = dv.getUint32(12, true);
  let width = dv.getUint32(16, true);
  const mipCount = Math.max(1, dv.getUint32(28, true));
  const pfFlags = dv.getUint32(80, true);
  const cc = dv.getUint32(84, true);
  const caps2 = dv.getUint32(112, true);
  if (caps2 & 0x200) throw new DdsError('Cubemaps are not supported');

  let format: DdsFormat | undefined;
  let srgb = false;
  let offset = 128;
  if (pfFlags & 0x4) {
    if (cc === fourCC('DX10')) {
      const dxgi = dv.getUint32(128, true);
      const f = DXGI[dxgi];
      if (!f) throw new DdsError(`Unsupported DXGI format ${dxgi}`);
      [format, srgb] = f;
      offset = 148;
    } else {
      format = FOURCC[cc];
      if (!format) throw new DdsError(`Unsupported FourCC ${String.fromCharCode(cc & 255, (cc >> 8) & 255, (cc >> 16) & 255, cc >>> 24)}`);
    }
  } else if (pfFlags & 0x40 && dv.getUint32(88, true) === 32) {
    // uncompressed 32-bit: check the red mask to tell RGBA from BGRA
    format = dv.getUint32(92, true) === 0x000000ff ? 'rgba8' : 'bgra8';
  } else {
    throw new DdsError('Unsupported uncompressed DDS layout');
  }

  const mips: Uint8Array[] = [];
  let w = width;
  let h = height;
  for (let i = 0; i < mipCount; i++) {
    const size = levelSize(format, w, h);
    if (offset + size > buf.length) break;
    mips.push(buf.subarray(offset, offset + size));
    offset += size;
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
  }
  if (!mips.length) throw new DdsError('DDS has no complete mip level');

  // drop oversized top levels
  while (mips.length > 1 && (width > maxSize || height > maxSize)) {
    mips.shift();
    width = Math.max(1, width >> 1);
    height = Math.max(1, height >> 1);
  }
  const fullChain = Math.floor(Math.log2(Math.max(width, height))) + 1;
  // convert BGRA -> RGBA so the webview has one uncompressed path
  if (format === 'bgra8') {
    for (let i = 0; i < mips.length; i++) {
      const m = Uint8Array.from(mips[i]!);
      for (let p = 0; p < m.length; p += 4) {
        const b = m[p]!;
        m[p] = m[p + 2]!;
        m[p + 2] = b;
      }
      mips[i] = m;
    }
    format = 'rgba8';
  }
  return { format, srgb, width, height, mips, completeChain: mips.length >= fullChain };
}
