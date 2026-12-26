import { chmod, link, lstat, rename, rm, unlink } from 'node:fs/promises';
import type { SessionOriginKind } from '../providers/types.js';
import {
  ensureDirectory,
  ensureParentDirectory,
  PRIVATE_FILE_MODE,
  readStatPath,
  removePath,
} from '../shared/file-system.js';
import type { CompressionAdapter } from './compression.js';
import { createTarArchive, extractTarArchive } from './directory-archive.js';
import { assertRestoredMatchesSource, readSha256Directory, readSha256File } from './hash.js';
import { findOriginKind, measureOriginBytes } from './origin.js';

interface ArchiveWriteRequest {
  readonly sessionId: string;
  readonly sessionPath: string;
  readonly archivePath: string;
  readonly restoredPath: string;
  readonly apply: boolean;
  readonly compression: CompressionAdapter;
  readonly sourceKind?: SessionOriginKind;
}

// What was read from the session, and what came back out of its new archive.
interface RoundTrip {
  readonly sourceBytes: number;
  readonly sourceSha256: string;
  readonly restoredSha256: string;
}

export async function writeVerifiedArchive(request: ArchiveWriteRequest) {
  const originKind = await findOriginKind(request.sessionPath, request.sourceKind);
  let roundTrip: RoundTrip;

  if (originKind == 'directory') {
    roundTrip = await roundTripDirectory(request);
  } else {
    roundTrip = await roundTripFile(request);
  }

  const { sourceBytes, sourceSha256, restoredSha256 } = roundTrip;

  assertRestoredMatchesSource({ sessionId: request.sessionId, sourceSha256, restoredSha256 });

  const archiveStat = await readStatPath(request.archivePath);

  // The original goes only after the archive has proven it gives back the same bytes.
  if (request.apply) {
    await removeOriginalSession(request.sessionPath);
  }

  return {
    sessionId: request.sessionId,
    archivePath: request.archivePath,
    sourceSha256,
    restoredSha256,
    sourceBytes,
    archiveBytes: archiveStat.size,
    removedOriginal: request.apply,
    sourceKind: originKind,
  };
}

async function roundTripFile(request: ArchiveWriteRequest): Promise<RoundTrip> {
  await ensureParentDirectory(request.archivePath);
  await ensureParentDirectory(request.restoredPath);

  const originStat = await readStatPath(request.sessionPath);
  const sourceSha256 = await readSha256File(request.sessionPath);

  await request.compression.compress({
    uncompressedPath: request.sessionPath,
    archivePath: request.archivePath,
  });
  await chmod(request.archivePath, PRIVATE_FILE_MODE);
  await request.compression.decompress({
    archivePath: request.archivePath,
    restoredPath: request.restoredPath,
  });

  const restoredSha256 = await readSha256File(request.restoredPath);

  return { sourceBytes: originStat.size, sourceSha256, restoredSha256 };
}

async function roundTripDirectory(request: ArchiveWriteRequest): Promise<RoundTrip> {
  await ensureParentDirectory(request.archivePath);
  await ensureDirectory(request.restoredPath);
  await removePath(request.restoredPath);
  await ensureParentDirectory(request.restoredPath);

  const sourceBytes = await measureOriginBytes(request.sessionPath, 'directory');
  const sourceSha256 = await readSha256Directory(request.sessionPath);
  const tarPath = `${request.archivePath}.tar`;
  const restoredTarPath = `${request.restoredPath}.tar`;

  // The plain tar files are only steps on the way, so they go even when a step fails.
  try {
    await createTarArchive({ sessionDirectoryPath: request.sessionPath, tarPath });
    await request.compression.compress({
      uncompressedPath: tarPath,
      archivePath: request.archivePath,
    });
    await chmod(request.archivePath, PRIVATE_FILE_MODE);
    await request.compression.decompress({
      archivePath: request.archivePath,
      restoredPath: restoredTarPath,
    });
    await extractTarArchive({ tarPath: restoredTarPath, destinationPath: request.restoredPath });

    const restoredSha256 = await readSha256Directory(request.restoredPath);

    return { sourceBytes, sourceSha256, restoredSha256 };
  } finally {
    await removePath(tarPath);
    await removePath(restoredTarPath);
  }
}

export async function removeOriginalSession(path: string): Promise<void> {
  try {
    // lstat looks at the link itself, so a session path swapped for a link after it was hashed
    // is refused instead of followed.
    const pathStat = await lstat(path);

    if (pathStat.isSymbolicLink()) {
      throw new Error(`Refusing to remove ${path}: it is now a symbolic link.`);
    }

    await rm(path, {
      force: false,
      recursive: pathStat.isDirectory(),
    });
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

// Moves the session aside before it is checked one last time. A provider that opens the session
// path from now on creates a new file there instead of writing into the copy about to be removed.
export async function holdOriginalSession(path: string, holdingPath: string): Promise<void> {
  const pathStat = await lstat(path);

  if (pathStat.isSymbolicLink()) {
    throw new Error(`Refusing to pack ${path}: it is now a symbolic link.`);
  }

  await rename(path, holdingPath);
}

// Puts a held session back without replacing anything that appeared at its path meanwhile.
export async function returnHeldSession(
  holdingPath: string,
  originalPath: string,
  originKind: SessionOriginKind,
): Promise<void> {
  try {
    if (originKind == 'directory') {
      // rename fails when a folder with files is already at the path.
      await rename(holdingPath, originalPath);
      return;
    }

    await link(holdingPath, originalPath);
    await unlink(holdingPath);
  } catch (error) {
    throw new Error(
      `Could not put the session back at ${originalPath}; it is kept at ${holdingPath}.`,
      { cause: error },
    );
  }
}
