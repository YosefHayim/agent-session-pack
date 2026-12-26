import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import type { ProviderId, SessionOriginKind } from '../providers/types.js';
import {
  isPathInsideOrSame,
  isPathPresent,
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  pickErrorMessage,
  readDirectoryDirents,
} from '../shared/file-system.js';
import { removeTerminalControlCharacters } from '../shared/report-text.js';
import { parseSessionManifest } from './manifest-document.js';
import { findArchivedStubCondition } from './stub.js';

export interface SessionManifest {
  readonly sessionId: string;
  readonly provider: ProviderId;
  readonly title: string;
  readonly slug: string;
  readonly originalPath: string;
  readonly archivePath: string;
  readonly sourceSha256: string;
  readonly sourceBytes: number;
  readonly archiveBytes?: number;
  readonly archivedAt: string;
  readonly sourceKind?: SessionOriginKind;
  // Set when the session was put back from this archive, so the live session continues it.
  readonly restoredAt?: string;
}

export type VaultSessionStatus = 'packed' | 'restored';

const warnedManifestPaths = new Set<string>();

// A link never replaces an existing manifest.
export async function writeSessionManifest(path: string, manifest: SessionManifest): Promise<void> {
  await placeSessionManifest({ path, manifest, place: link });
}

// A rename swaps the old manifest for the new one in a single step.
export async function replaceSessionManifest(
  path: string,
  manifest: SessionManifest,
): Promise<void> {
  await placeSessionManifest({ path, manifest, place: rename });
}

// The manifest is written to a staging file and then put in place, so a reader never sees a
// half-written one.
async function placeSessionManifest(request: {
  readonly path: string;
  readonly manifest: SessionManifest;
  readonly place: (stagingPath: string, path: string) => Promise<void>;
}): Promise<void> {
  const { path, manifest, place } = request;
  const stagingPath = `${path}.${process.pid}.staging`;

  try {
    await mkdir(dirname(path), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    await writeFile(stagingPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: 'wx',
      mode: PRIVATE_FILE_MODE,
    });
    await place(stagingPath, path);
  } catch (error) {
    throw new Error(`Could not write session manifest ${path}`, { cause: error });
  } finally {
    await rm(stagingPath, { force: true });
  }
}

// Returns null when the vault has no manifest at this path.
export async function readVaultSessionManifest(
  vaultPath: string,
  manifestPath: string,
): Promise<SessionManifest | null> {
  const hasManifest = await isPathPresent(manifestPath);

  if (hasManifest == false) {
    return null;
  }

  const manifest = await readSessionManifest(manifestPath);
  assertManifestPathsSafe(vaultPath, manifest);

  return manifest;
}

export async function readSessionManifest(path: string): Promise<SessionManifest> {
  try {
    const manifestText = await readFile(path, 'utf8');
    const parsed: unknown = JSON.parse(manifestText);

    return parseSessionManifest(parsed);
  } catch (error) {
    throw new Error(`Could not read session manifest ${path}`, { cause: error });
  }
}

export async function listSessionManifestPaths(root: string): Promise<ReadonlyArray<string>> {
  const dirents = await readDirectoryDirents(root);
  const manifestPaths: string[] = [];

  for (const dirent of dirents) {
    const childPath = join(root, dirent.name);

    if (dirent.isDirectory()) {
      for (const nestedPath of await listSessionManifestPaths(childPath)) {
        manifestPaths.push(nestedPath);
      }
    } else if (dirent.isFile() && dirent.name.endsWith('.json')) {
      // Manifests are the only .json files in the vault manifests folder.
      manifestPaths.push(childPath);
    }
  }

  return manifestPaths;
}

export async function listVaultSessionManifests(
  vaultPath: string,
): Promise<ReadonlyArray<SessionManifest>> {
  const manifestPaths = await listSessionManifestPaths(join(vaultPath, 'manifests'));
  const manifests: SessionManifest[] = [];

  for (const manifestPath of manifestPaths) {
    try {
      const manifest = await readSessionManifest(manifestPath);
      assertManifestPathsSafe(vaultPath, manifest);
      manifests.push(manifest);
    } catch (error) {
      warnSkippedManifest(manifestPath, error);
    }
  }

  return manifests;
}

// Restoring keeps the archive, so the vault alone can't tell whether a session is still packed.
export async function findVaultSessionStatus(
  manifest: SessionManifest,
): Promise<VaultSessionStatus> {
  const isOriginalPresent = await isPathPresent(manifest.originalPath);

  if (!isOriginalPresent) {
    return 'packed';
  }

  const originKind = manifest.sourceKind ?? 'file';
  const stubCondition = await findArchivedStubCondition(manifest.originalPath, originKind);

  if (stubCondition == 'not-stub') {
    return 'restored';
  }

  return 'packed';
}

// A manifest decides which file a restore writes, so its paths must point where pack put them.
function assertManifestPathsSafe(vaultPath: string, manifest: SessionManifest): void {
  if (!isPathInsideOrSame(manifest.archivePath, join(vaultPath, 'archives'))) {
    throw new Error('Session manifest archivePath is outside the vault archives folder.');
  }

  if (!isAbsolute(manifest.originalPath)) {
    throw new Error('Session manifest originalPath must be an absolute path.');
  }

  if (normalize(manifest.originalPath) != manifest.originalPath) {
    throw new Error('Session manifest originalPath must not contain . or .. parts.');
  }
}

function warnSkippedManifest(manifestPath: string, error: unknown): void {
  if (warnedManifestPaths.has(manifestPath)) {
    return;
  }

  warnedManifestPaths.add(manifestPath);

  const printablePath = removeTerminalControlCharacters(manifestPath);
  const errorMessage = pickErrorMessage(error);
  const printableReason = removeTerminalControlCharacters(errorMessage);

  process.stderr.write(`Skipped session manifest ${printablePath}: ${printableReason}\n`);
}
