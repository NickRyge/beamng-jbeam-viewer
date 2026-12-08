// Skin editor relief in the shaders (2026-12-07): the live relief is kept as heights (R = raised, G = sunk, in
// accumulator steps), and the views work out the normal from them per pixel with the same rule as the export's
// normalBytes (src/skin/relief.ts): each step's wall on the inside pixels of the layer that makes it. Shared by the
// car (meshes.ts, Lit) and the flat view (skinView.ts, View: relief).
import { HEIGHT_STEPS } from '../skin/relief';
import { RELIEF_DEPTH } from '../skin/project';

/** Uniforms: reliefTex (heights), reliefK (texture pixels per export pixel). reliefNormal(uv): x = +u, y = +v down. */
export const RELIEF_GLSL = /* glsl */ `
uniform sampler2D reliefTex;
uniform float reliefK;
vec2 rlH(ivec2 p, ivec2 sz) { return texelFetch(reliefTex, clamp(p, ivec2(0), sz - 1), 0).rg * 255.0; }
float rlOwn(float v, float b, float f) { return max(v - b, 0.0) + min(f - v, 0.0); }
vec3 rlNormalAt(ivec2 p, ivec2 sz) {
  vec2 c = rlH(p, sz);
  vec2 l = rlH(p - ivec2(1, 0), sz);
  vec2 r = rlH(p + ivec2(1, 0), sz);
  vec2 t = rlH(p - ivec2(0, 1), sz);
  vec2 b = rlH(p + ivec2(0, 1), sz);
  float s = ${RELIEF_DEPTH.toFixed(6)} * reliefK / ${HEIGHT_STEPS.toFixed(6)};
  float gx = (rlOwn(c.x, l.x, r.x) - rlOwn(c.y, l.y, r.y)) * s;
  float gy = (rlOwn(c.x, t.x, b.x) - rlOwn(c.y, t.y, b.y)) * s;
  return normalize(vec3(-gx, -gy, 1.0));
}
vec3 reliefNormal(vec2 uv) {
  ivec2 sz = textureSize(reliefTex, 0);
  vec2 f = fract(uv) * vec2(sz) - 0.5;
  ivec2 p = ivec2(floor(f));
  vec2 w = f - floor(f);
  // the normals of the four texels around the point, blended (smooth like a filtered normal map)
  vec3 n = mix(mix(rlNormalAt(p, sz), rlNormalAt(p + ivec2(1, 0), sz), w.x), mix(rlNormalAt(p + ivec2(0, 1), sz), rlNormalAt(p + ivec2(1, 1), sz), w.x), w.y);
  return normalize(n);
}`;
