import * as fs from 'node:fs';
import * as path from 'node:path';
import { LooseDirSource } from './LooseDirSource';
import { VirtualFS } from './VirtualFS';
import { ZipSource } from './ZipSource';
import type { IFileSource } from './types';

/** Source priorities. Higher shadows lower for the same VPath. */
export const PRIORITY = { workspace: 100, mod: 50, game: 0 } as const;

const STEAM_GUESSES = [
  'C:/Program Files (x86)/Steam/steamapps/common/BeamNG.drive',
  'C:/Program Files/Steam/steamapps/common/BeamNG.drive',
  'D:/Steam/steamapps/common/BeamNG.drive',
  'D:/SteamLibrary/steamapps/common/BeamNG.drive',
  'E:/SteamLibrary/steamapps/common/BeamNG.drive',
];

function isGameDir(p: string): boolean {
  return fs.existsSync(path.join(p, 'content', 'vehicles'));
}

/** Configured game path if valid, otherwise the first Steam guess that looks like an install. */
export function findGamePath(configured: string | undefined): string | undefined {
  if (configured && isGameDir(configured)) return configured;
  return STEAM_GUESSES.find(isGameDir);
}

export interface MountOptions {
  gamePath?: string;
  /** Mod folders or .zips layered above the game. */
  extraMods: string[];
  /** Workspace folders; only those containing `vehicles/` are mounted. */
  workspaceFolders: string[];
}

export interface MountResult {
  vfs: VirtualFS;
  gamePath?: string;
  warnings: string[];
  millis: number;
}

async function openModPath(p: string, kind: 'mod' | 'workspace', priority: number): Promise<IFileSource> {
  return p.toLowerCase().endsWith('.zip')
    ? ZipSource.open(p, kind, priority)
    : LooseDirSource.open(p, kind, priority);
}

/** Build the layered VFS: workspace mod(s) > extraMods > game content/vehicles/*.zip. */
export async function mountSources(opts: MountOptions): Promise<MountResult> {
  const t0 = Date.now();
  const warnings: string[] = [];
  const vfs = new VirtualFS();

  const gamePath = findGamePath(opts.gamePath);
  if (!gamePath) {
    warnings.push('BeamNG install not found. Set "beamngViewer.gamePath".');
  } else {
    const dir = path.join(gamePath, 'content', 'vehicles');
    const zips = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.zip'));
    const opened = await Promise.allSettled(
      zips.map((z) => ZipSource.open(path.join(dir, z), 'game', PRIORITY.game)),
    );
    opened.forEach((r, i) => {
      if (r.status === 'fulfilled') vfs.add(r.value);
      else warnings.push(`Could not open ${zips[i]}: ${String(r.reason)}`);
    });
  }

  for (const [i, p] of opts.extraMods.entries()) {
    try {
      // earlier entries in the list win over later ones
      vfs.add(await openModPath(p, 'mod', PRIORITY.mod - i * 0.001));
    } catch (e) {
      warnings.push(`Could not open mod ${p}: ${String(e)}`);
    }
  }

  for (const ws of opts.workspaceFolders) {
    if (fs.existsSync(path.join(ws, 'vehicles'))) {
      vfs.add(await openModPath(ws, 'workspace', PRIORITY.workspace));
    }
  }

  return { vfs, gamePath, warnings, millis: Date.now() - t0 };
}
