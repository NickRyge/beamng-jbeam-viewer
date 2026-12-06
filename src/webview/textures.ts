// Turning host texture messages into three.js textures (shared by the car view and the skin editor's flat view;
// each WebGL context needs its own texture objects).
import * as THREE from 'three';
import type { TextureMsg } from '../protocol/messages';
import { invalidate } from './frame';

const FORMATS: Record<string, { format: THREE.CompressedPixelFormat; ext: string }> = {
  bc1: { format: THREE.RGBA_S3TC_DXT1_Format, ext: 'WEBGL_compressed_texture_s3tc' },
  bc2: { format: THREE.RGBA_S3TC_DXT3_Format, ext: 'WEBGL_compressed_texture_s3tc' },
  bc3: { format: THREE.RGBA_S3TC_DXT5_Format, ext: 'WEBGL_compressed_texture_s3tc' },
  bc4: { format: THREE.RED_RGTC1_Format, ext: 'EXT_texture_compression_rgtc' },
  bc5: { format: THREE.RED_GREEN_RGTC2_Format, ext: 'EXT_texture_compression_rgtc' },
  bc7: { format: THREE.RGBA_BPTC_Format, ext: 'EXT_texture_compression_bptc' },
};

export const COMPRESSED_EXTENSIONS = [
  'WEBGL_compressed_texture_s3tc',
  'WEBGL_compressed_texture_s3tc_srgb',
  'EXT_texture_compression_rgtc',
  'EXT_texture_compression_bptc',
];

/** Compressed-texture extensions this renderer supports. */
export function textureCaps(renderer: THREE.WebGLRenderer): Set<string> {
  return new Set(COMPRESSED_EXTENSIONS.filter((e) => renderer.extensions.has(e)));
}

/**
 * A texture from a host message: images via createImageBitmap, RGBA8 as data, BC formats uploaded compressed.
 * UVs follow the files (row 0 = v 0), so nothing is flipped. `warn` gets a message when the GPU can't decode a format.
 */
export async function makeTexture(
  msg: Exclude<TextureMsg, { kind: 'error' }>,
  srgb: boolean,
  renderer: THREE.WebGLRenderer,
  caps: Set<string>,
  warn: (key: string, message: string) => void,
): Promise<THREE.Texture | undefined> {
  let tex: THREE.Texture;
  if (msg.kind === 'image') {
    const bmp = await createImageBitmap(new Blob([msg.bytes as BlobPart], { type: msg.mime }), { imageOrientation: 'none' });
    tex = new THREE.Texture(bmp);
    tex.flipY = false;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
  } else if (msg.format === 'rgba8') {
    const mips = msg.mips.map((data, i) => ({ data, width: Math.max(1, msg.width >> i), height: Math.max(1, msg.height >> i) }));
    const d = new THREE.DataTexture(mips[0]!.data, msg.width, msg.height, THREE.RGBAFormat);
    d.mipmaps = msg.completeChain ? (mips as unknown as THREE.DataTexture['mipmaps']) : [];
    d.minFilter = msg.completeChain ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    tex = d;
  } else {
    const f = FORMATS[msg.format];
    if (!f || !caps.has(f.ext)) {
      warn(`fmt:${msg.format}`, `This GPU/webview cannot decode ${msg.format.toUpperCase()} textures (${f?.ext}); those maps are skipped.`);
      return undefined;
    }
    const mips = msg.mips.map((data, i) => ({ data, width: Math.max(1, msg.width >> i), height: Math.max(1, msg.height >> i) }));
    const c = new THREE.CompressedTexture(mips as unknown as ImageData[], msg.width, msg.height, f.format);
    c.minFilter = msg.completeChain ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    c.generateMipmaps = false;
    tex = c;
  }
  let useSrgb = srgb;
  if (srgb && msg.kind === 'compressed' && ['bc1', 'bc2', 'bc3'].includes(msg.format) && !caps.has('WEBGL_compressed_texture_s3tc_srgb')) {
    useSrgb = false; // no sRGB DXT support: upload as linear (slightly too bright) rather than fail
  }
  tex.colorSpace = useSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  invalidate(); // the caller binds it before the next frame
  return tex;
}
