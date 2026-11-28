export type SourceKind = 'workspace' | 'mod' | 'game' | 'cache';

/**
 * One layer of the virtual filesystem: a loose folder or a zip archive.
 * Paths handed in/out are VPaths (see vpath.ts). Implementations index their
 * file list once on open; reads are on demand.
 */
export interface IFileSource {
  /** Stable id, e.g. the absolute folder/zip path. */
  readonly id: string;
  /** Short human label for UI ("etk800.zip", "danish_police_live"). */
  readonly label: string;
  readonly kind: SourceKind;
  /** Higher wins when several sources have the same VPath. */
  readonly priority: number;

  /** Number of indexed files. */
  readonly fileCount: number;
  /** All VPaths (original casing) whose lower-cased key starts with `prefixKey` (already lower-cased). */
  list(prefixKey: string): string[];
  has(vpath: string): boolean;
  read(vpath: string): Promise<Buffer>;
  /** First `bytes` bytes of a file (fewer if the file is shorter). Zip entries stop inflating early. */
  readPrefix(vpath: string, bytes: number): Promise<Buffer>;
  /**
   * Cheap content fingerprint for cache keys. It changes whenever the file changes.
   * Zip: crc32+size from the central directory (no read). Loose: mtime+size.
   */
  fingerprint(vpath: string): Promise<string>;
  /** Contents change with every keystroke (unsaved editors): never persist caches keyed on it. */
  readonly volatile?: boolean;
  /** The file on disk behind a VPath, when there is one (loose folders, unsaved-editor overlay). */
  absPath?(vpath: string): string | undefined;
  dispose(): void;
}
