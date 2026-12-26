import { resolve } from 'node:path';
import { allProviders } from '../providers/all.js';
import type { SessionOriginKind } from '../providers/types.js';
import {
  ensureParentDirectory,
  isPathInsideOrSame,
  isPathPresent,
  removePath,
} from '../shared/file-system.js';
import type { CompressionAdapter } from '../vault/compression.js';
import { restoreDirectoryArchive } from '../vault/directory-archive.js';
import { readSha256File, readSha256Path } from '../vault/hash.js';
import { withVaultLock } from '../vault/lock.js';
import {
  readVaultSessionManifest,
  replaceSessionManifest,
  type SessionManifest,
} from '../vault/manifest.js';
import { createSessionManifestPath, restorePathForManifest } from '../vault/paths.js';
import {
  findArchivedStubCondition,
  moveOpenedStubAside,
  placeRestoredSession,
  removeUntouchedStub,
} from '../vault/stub.js';

interface RestoreManifestRequest {
  readonly compression: CompressionAdapter;
  readonly home: string;
  readonly manifest: SessionManifest;
  readonly vaultPath: string;
}

export interface ManifestRestore {
  readonly status: 'already-present' | 'conflict' | 'restored';
  // Where new data written into an opened stub was moved, so nothing is lost.
  readonly conflictCopyPath: string | null;
}

export async function restoreManifest(request: RestoreManifestRequest): Promise<ManifestRestore> {
  const { home, manifest, vaultPath } = request;
  assertOriginalPathInProviderRoots(manifest, home);

  const manifestPath = createSessionManifestPath(vaultPath, {
    id: manifest.sessionId,
    originalPath: manifest.originalPath,
    provider: manifest.provider,
  });

  return withVaultLock(vaultPath, async function restoreLockedManifest() {
    // Another run may have packed the session again since this manifest was read.
    const savedManifest = await readVaultSessionManifest(vaultPath, manifestPath);

    if (savedManifest == null) {
      return restoreManifestInPlace(request);
    }

    assertOriginalPathInProviderRoots(savedManifest, home);

    const manifestRestore = await restoreManifestInPlace({ ...request, manifest: savedManifest });

    if (manifestRestore.status != 'conflict') {
      await saveRestoreTime(manifestPath, savedManifest);
    }

    return manifestRestore;
  });
}

async function saveRestoreTime(manifestPath: string, manifest: SessionManifest): Promise<void> {
  try {
    await replaceSessionManifest(manifestPath, {
      ...manifest,
      restoredAt: new Date().toISOString(),
    });
  } catch {
    // The session is back in place. Without this time, the next pack compares the bytes instead.
  }
}

// A manifest is a file on disk that anyone with write access to the vault could edit, so its
// original path must point into the provider's own session folders before anything is written.
function assertOriginalPathInProviderRoots(manifest: SessionManifest, home: string): void {
  const provider = allProviders.find(function isManifestProvider(knownProvider) {
    return knownProvider.id == manifest.provider;
  });

  if (provider == null) {
    throw new Error(
      `Refusing to restore session ${manifest.sessionId}: unknown provider ${manifest.provider}.`,
    );
  }

  const isInsideProviderRoot = provider.defaultRoots(home).some(function isInsideRoot(rootPath) {
    const isRootItself = resolve(rootPath) == resolve(manifest.originalPath);

    return isPathInsideOrSame(manifest.originalPath, rootPath) && isRootItself == false;
  });

  if (isInsideProviderRoot == false) {
    throw new Error(
      `Refusing to restore session ${manifest.sessionId}: ${manifest.originalPath} is outside the ${provider.label} session folders.`,
    );
  }
}

async function restoreManifestInPlace(request: RestoreManifestRequest): Promise<ManifestRestore> {
  const { manifest } = request;
  const originKind = manifest.sourceKind ?? 'file';
  const isOriginalPresent = await isPathPresent(manifest.originalPath);

  if (isOriginalPresent == false) {
    await restoreArchivedSession(request, originKind);
    return { status: 'restored', conflictCopyPath: null };
  }

  const stubCondition = await findArchivedStubCondition(manifest.originalPath, originKind);

  if (stubCondition == 'not-stub') {
    const status = await compareLiveSession(manifest, originKind);
    return { status, conflictCopyPath: null };
  }

  if (stubCondition == 'untouched') {
    await removeUntouchedStub(manifest.originalPath, originKind);
    await restoreArchivedSession(request, originKind);
    return { status: 'restored', conflictCopyPath: null };
  }

  const conflictCopyPath = await moveOpenedStubAside(manifest.originalPath, originKind);

  // The new data has already moved aside, so a failed restore must still say where it went.
  try {
    await restoreArchivedSession(request, originKind);
  } catch (error) {
    throw new Error(
      `Could not restore ${manifest.originalPath}. New data written after packing was kept at ${conflictCopyPath}.`,
      { cause: error },
    );
  }

  return { status: 'restored', conflictCopyPath };
}

async function compareLiveSession(
  manifest: SessionManifest,
  originKind: SessionOriginKind,
): Promise<'already-present' | 'conflict'> {
  const liveSha256 = await readSha256Path(manifest.originalPath, originKind);

  if (liveSha256 == manifest.sourceSha256) {
    return 'already-present';
  }

  return 'conflict';
}

async function restoreArchivedSession(
  request: RestoreManifestRequest,
  originKind: SessionOriginKind,
): Promise<void> {
  const { compression, manifest, vaultPath } = request;
  const restoredPath = restorePathForManifest(vaultPath, manifest, originKind);

  if (originKind == 'directory') {
    await restoreDirectoryArchive({
      sessionId: manifest.sessionId,
      archivePath: manifest.archivePath,
      restoredPath,
      originalPath: manifest.originalPath,
      expectedSha256: manifest.sourceSha256,
      compression,
    });
    return;
  }

  await ensureParentDirectory(restoredPath);
  await compression.decompress({ archivePath: manifest.archivePath, restoredPath });

  const restoredSha256 = await readSha256File(restoredPath);

  if (restoredSha256 != manifest.sourceSha256) {
    await removePath(restoredPath);
    throw createVerificationError(manifest, restoredSha256);
  }

  await placeRestoredSession(restoredPath, manifest.originalPath, 'file');

  const placedSha256 = await readSha256File(manifest.originalPath);

  if (placedSha256 != manifest.sourceSha256) {
    throw createVerificationError(manifest, placedSha256);
  }
}

function createVerificationError(manifest: SessionManifest, restoredSha256: string): Error {
  return new Error(
    `Archive verification failed for session ${manifest.sessionId}: source ${manifest.sourceSha256} does not match restored ${restoredSha256}`,
  );
}
