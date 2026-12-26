import { rm } from 'node:fs/promises';
import type { DiscoveredSession, SessionOriginKind } from '../providers/types.js';
import { readSha256FileStart, readSha256Path } from '../vault/hash.js';
import type { SessionManifest } from '../vault/manifest.js';
import { isArchiveOfSession } from '../vault/paths.js';
import { findArchivedStubCondition } from '../vault/stub.js';

// Packing again deletes the previous archive, so it may not be the only place that still holds
// some messages. Returns null when the session can be packed again.
export async function findPackAgainProblem(
  previousManifest: SessionManifest,
  originKind: SessionOriginKind,
): Promise<string | null> {
  const stubCondition = await findArchivedStubCondition(previousManifest.originalPath, originKind);

  if (stubCondition != 'not-stub') {
    return 'already archived in the vault';
  }

  let continuesArchive: boolean;

  if (originKind == 'directory') {
    continuesArchive = await isFolderFromArchive(previousManifest);
  } else {
    continuesArchive = await startsWithArchivedMessages(previousManifest);
  }

  if (continuesArchive) {
    return null;
  }

  return 'its archive may hold messages that this session does not have';
}

// Agents rewrite the files inside a session folder, so changed bytes say nothing about lost
// messages. A saved restore time shows that the folder came out of this archive.
async function isFolderFromArchive(manifest: SessionManifest): Promise<boolean> {
  if (manifest.restoredAt != null) {
    return true;
  }

  const folderSha256 = await readSha256Path(manifest.originalPath, 'directory');

  return folderSha256 == manifest.sourceSha256;
}

// Agents add new messages at the end of a session file, so the archived ones must be its start.
async function startsWithArchivedMessages(manifest: SessionManifest): Promise<boolean> {
  const startSha256 = await readSha256FileStart(manifest.originalPath, manifest.sourceBytes);

  return startSha256 == manifest.sourceSha256;
}

export async function removeReplacedArchive(
  previousManifest: SessionManifest,
  session: DiscoveredSession,
): Promise<void> {
  // A damaged manifest could name the archive of another session.
  if (!isArchiveOfSession(previousManifest.archivePath, session)) {
    return;
  }

  try {
    await rm(previousManifest.archivePath, { force: true });
  } catch {
    // The session is safely packed. An old archive that stays behind only takes disk space.
  }
}
