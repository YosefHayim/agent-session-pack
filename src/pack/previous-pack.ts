import type { SessionOriginKind } from '../providers/types.js';
import { readSha256FileStart, readSha256Path } from '../vault/hash.js';
import type { SessionManifest } from '../vault/manifest.js';
import { findArchivedStubCondition } from '../vault/stub.js';

// Packing again deletes the previous archive, so the session at the original path must be the one
// that came out of it. Returns null when it is.
export async function findPackAgainProblem(
  previousManifest: SessionManifest,
  originKind: SessionOriginKind,
): Promise<string | null> {
  const stubCondition = await findArchivedStubCondition(previousManifest.originalPath, originKind);

  if (stubCondition != 'not-stub') {
    return 'already archived in the vault';
  }

  if (previousManifest.restoredAt != null) {
    return null;
  }

  // Older versions did not save restoredAt, and an agent can write a new session over the stub.
  // Then only the bytes show whether the archived messages are still here.
  const hasArchivedBytes = await hasAllArchivedBytes(previousManifest, originKind);

  if (hasArchivedBytes) {
    return null;
  }

  return 'its archive may hold messages that this session does not have';
}

async function hasAllArchivedBytes(
  manifest: SessionManifest,
  originKind: SessionOriginKind,
): Promise<boolean> {
  if (originKind == 'directory') {
    const folderSha256 = await readSha256Path(manifest.originalPath, 'directory');

    return folderSha256 == manifest.sourceSha256;
  }

  // Agents add new messages at the end of the file, so the archived ones are its start.
  const startSha256 = await readSha256FileStart(manifest.originalPath, manifest.sourceBytes);

  return startSha256 == manifest.sourceSha256;
}
