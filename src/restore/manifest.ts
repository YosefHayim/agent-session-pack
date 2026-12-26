import { resolve } from 'node:path';
import {
  type CompressionAdapter,
  ensureParentDirectory,
  findArchivedStubCondition,
  isPathInsideOrSame,
  isPathPresent,
  moveOpenedStubAside,
  placeRestoredSession,
  readSha256File,
  readSha256Path,
  removePath,
  removeUntouchedStub,
  restoreDirectoryArchive,
  restorePathForManifest,
  type SessionManifest,
  withVaultLock,
} from '../archive.js';
import { allProviders, type SessionOriginKind } from '../providers.js';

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
  assertOriginalPathInProviderRoots(request.manifest, request.home);

  return withVaultLock(request.vaultPath, function restoreLockedManifest() {
    return restoreManifestInPlace(request);
  });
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
