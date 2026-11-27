/**
 * Virtual paths mirror the game's VFS: always forward slashes, always a leading '/',
 * e.g. "/vehicles/etk800/etk800.jbeam".
 * The game is case-insensitive (Windows), so lookups use a lower-cased key.
 */

/** Normalise any path (backslashes, missing leading slash, duplicate slashes) to a VPath. */
export function normalizeVPath(p: string): string {
  let s = p.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (!s.startsWith('/')) s = '/' + s;
  return s;
}

/** Case-insensitive lookup key for a VPath. */
export function vkey(p: string): string {
  return normalizeVPath(p).toLowerCase();
}

/** Split a VPath into segments without empty parts. "/vehicles/a/b.pc" -> ["vehicles","a","b.pc"]. */
export function vsegments(p: string): string[] {
  return normalizeVPath(p).split('/').filter((s) => s.length > 0);
}

export function vextname(p: string): string {
  const base = p.slice(p.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

export function vbasename(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}
