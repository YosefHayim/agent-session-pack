import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import type { DiscoveredSession, SessionOriginKind } from '../providers/types.js';
import { hasSymbolicLink, isPathPresent, removePath } from '../shared/file-system.js';
import {
  holdOriginalSession,
  returnHeldSession,
  writeVerifiedArchive,
} from '../vault/archive-writer.js';
import type { CompressionAdapter } from '../vault/compression.js';
import { readSha256Path } from '../vault/hash.js';
import {
  readVaultSessionManifest,
  replaceSessionManifest,
  type SessionManifest,
  writeSessionManifest,
} from '../vault/manifest.js';
import {
  archivePathForSession,
  createReplacementArchivePath,
  createSessionManifestPath,
  createSessionVerificationPath,
} from '../vault/paths.js';
import { writeArchivedStub } from '../vault/stub.js';
import { findPackAgainProblem } from './previous-pack.js';

interface PackSessionRequest {
  readonly session: DiscoveredSession;
  readonly compression: CompressionAdapter;
  readonly now: Date;
  readonly vaultPath: string;
}

interface SessionPaths {
  readonly originalPath: string;
  readonly archivePath: string;
  readonly restoredPath: string;
  readonly manifestPath: string;
  readonly holdingPath: string;
  readonly originKind: SessionOriginKind;
  // Set when the session was packed before. Its archive is replaced by the new one.
  readonly previousManifest: SessionManifest | null;
}

export type SessionPacking =
  | { readonly status: 'packed'; readonly archiveBytes: number; readonly sourceBytes: number }
  | { readonly status: 'skipped'; readonly reason: string };

// Each step either finishes the pack or puts the session back the way it was, so a failure
// never leaves an archive without a manifest or a session without its data.
export async function packSession(request: PackSessionRequest): Promise<SessionPacking> {
  const { session, vaultPath } = request;
  const previousManifest = await readVaultSessionManifest(
    vaultPath,
    createSessionManifestPath(vaultPath, session),
  );
  const paths = createSessionPaths(session, vaultPath, previousManifest);
  const skipReason = await findPackSkipReason(paths);

  if (skipReason != null) {
    return { status: 'skipped', reason: skipReason };
  }

  const archived = await archiveAndHoldSession(request, paths);

  await removePath(paths.restoredPath);

  // The agent may have written to the session while it was being compressed.
  const heldSha256 = await readSha256Path(paths.holdingPath, paths.originKind);

  if (heldSha256 != archived.sourceSha256) {
    // The archive holds an older copy, so it goes even when the session cannot be put back.
    // Otherwise later runs would see the archive and call the session already archived.
    try {
      await returnHeldSession(paths.holdingPath, paths.originalPath, paths.originKind);
    } finally {
      await removePath(paths.archivePath);
    }

    return { status: 'skipped', reason: 'changed while packing' };
  }

  await writeManifestForHeldSession(request, paths, archived);
  await writeStubForHeldSession(request.session, paths);
  await removePath(paths.holdingPath);

  if (previousManifest != null) {
    await removeReplacedArchive(previousManifest.archivePath);
  }

  return {
    status: 'packed',
    archiveBytes: archived.archiveBytes,
    sourceBytes: archived.sourceBytes,
  };
}

function createSessionPaths(
  session: DiscoveredSession,
  vaultPath: string,
  previousManifest: SessionManifest | null,
): SessionPaths {
  const originKind = session.sourceKind ?? 'file';
  let archivePath = archivePathForSession(vaultPath, session, originKind);

  if (previousManifest != null) {
    archivePath = createReplacementArchivePath(vaultPath, session, originKind);
  }

  return {
    originalPath: session.originalPath,
    archivePath,
    restoredPath: createSessionVerificationPath(vaultPath, session, originKind),
    manifestPath: createSessionManifestPath(vaultPath, session),
    // A random name, so a copy kept here after a failed run is never replaced by a later run.
    holdingPath: `${session.originalPath}.asp-packing-${randomUUID()}`,
    originKind,
    previousManifest,
  };
}

async function findPackSkipReason(paths: SessionPaths): Promise<string | null> {
  const hasArchive = await isPathPresent(paths.archivePath);

  if (hasArchive) {
    return 'already archived in the vault';
  }

  if (paths.previousManifest != null) {
    const packAgainProblem = await findPackAgainProblem(paths.previousManifest, paths.originKind);

    if (packAgainProblem != null) {
      return packAgainProblem;
    }
  }

  // Following a link could pack, and then delete, files outside the provider store.
  const isLinked = await hasSymbolicLink(paths.originalPath);

  if (isLinked) {
    return 'contains a symbolic link';
  }

  return null;
}

async function archiveAndHoldSession(request: PackSessionRequest, paths: SessionPaths) {
  try {
    const archived = await writeVerifiedArchive({
      sessionId: request.session.id,
      sessionPath: paths.originalPath,
      archivePath: paths.archivePath,
      restoredPath: paths.restoredPath,
      apply: false,
      compression: request.compression,
      sourceKind: paths.originKind,
    });
    await holdOriginalSession(paths.originalPath, paths.holdingPath);
    return archived;
  } catch (error) {
    // findPackSkipReason found no archive here, and the vault lock keeps other runs out, so any
    // archive at this path was written by this run.
    await removePath(paths.archivePath);
    await removePath(paths.restoredPath);
    throw error;
  }
}

async function writeManifestForHeldSession(
  request: PackSessionRequest,
  paths: SessionPaths,
  archived: Awaited<ReturnType<typeof writeVerifiedArchive>>,
): Promise<void> {
  const manifest: SessionManifest = {
    sessionId: request.session.id,
    provider: request.session.provider,
    title: request.session.title,
    slug: request.session.slug,
    originalPath: paths.originalPath,
    archivePath: paths.archivePath,
    sourceSha256: archived.sourceSha256,
    sourceBytes: archived.sourceBytes,
    archiveBytes: archived.archiveBytes,
    archivedAt: request.now.toISOString(),
    sourceKind: paths.originKind,
  };

  try {
    if (paths.previousManifest == null) {
      await writeSessionManifest(paths.manifestPath, manifest);
    } else {
      await replaceSessionManifest(paths.manifestPath, manifest);
    }
  } catch (error) {
    await returnHeldSession(paths.holdingPath, paths.originalPath, paths.originKind);
    await removePath(paths.archivePath);
    throw error;
  }
}

async function writeStubForHeldSession(
  session: DiscoveredSession,
  paths: SessionPaths,
): Promise<void> {
  try {
    // Leave a tiny listable stub so GUIs can still see the session; watch materializes on open.
    await writeArchivedStub({
      originalPath: paths.originalPath,
      sessionId: session.id,
      provider: session.provider,
      sourceKind: paths.originKind,
    });
  } catch (error) {
    // Something new is at the session path, or the stub could not be written. Undo the pack.
    // The session goes back first; if that fails, the manifest and archive stay as a second copy.
    await returnHeldSession(paths.holdingPath, paths.originalPath, paths.originKind);

    if (paths.previousManifest == null) {
      await removePath(paths.manifestPath);
    } else {
      await replaceSessionManifest(paths.manifestPath, paths.previousManifest);
    }

    await removePath(paths.archivePath);
    throw error;
  }
}

async function removeReplacedArchive(archivePath: string): Promise<void> {
  try {
    // Without the recursive option this can only remove a file, whatever the manifest says.
    await rm(archivePath, { force: true });
  } catch {
    // The session is safely packed. An old archive that stays behind only takes disk space.
  }
}
