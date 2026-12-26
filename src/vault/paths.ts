import { createHash, randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import type { DiscoveredSession, SessionOriginKind } from '../providers/types.js';
import type { SessionManifest } from './manifest.js';

const ARCHIVE_KEY_HASH_LENGTH = 12;
const SAFE_NAME_CHARACTERS = 'abcdefghijklmnopqrstuvwxyz0123456789._-';

export function createDefaultVaultPath(home: string): string {
  return join(home, '.agent-session-pack');
}

export function archivePathForSession(
  vaultPath: string,
  session: DiscoveredSession,
  originKind: SessionOriginKind,
): string {
  const archiveKey = createSessionArchiveKey(session.id, session.originalPath);

  return join(vaultPath, 'archives', session.provider, createArchiveName(archiveKey, originKind));
}

// The random part keeps the new archive apart from the one it replaces, so both exist until the
// new one is proven. The manifest says which archive belongs to the session.
export function createReplacementArchivePath(
  vaultPath: string,
  session: DiscoveredSession,
  originKind: SessionOriginKind,
): string {
  const archiveKey = createSessionArchiveKey(session.id, session.originalPath);
  const archiveName = createArchiveName(`${archiveKey}-${randomUUID()}`, originKind);

  return join(vaultPath, 'archives', session.provider, archiveName);
}

export function isArchiveOfSession(archivePath: string, session: DiscoveredSession): boolean {
  const archiveKey = createSessionArchiveKey(session.id, session.originalPath);

  return basename(archivePath).startsWith(archiveKey);
}

function createArchiveName(nameWithoutExtension: string, originKind: SessionOriginKind): string {
  if (originKind == 'directory') {
    return `${nameWithoutExtension}.tar.zst`;
  }

  return `${nameWithoutExtension}.jsonl.zst`;
}

type SessionLocation = Pick<DiscoveredSession, 'id' | 'originalPath' | 'provider'>;

export function createSessionManifestPath(vaultPath: string, session: SessionLocation): string {
  const archiveKey = createSessionArchiveKey(session.id, session.originalPath);

  return join(vaultPath, 'manifests', session.provider, `${archiveKey}.json`);
}

export function createSessionVerificationPath(
  vaultPath: string,
  session: DiscoveredSession,
  originKind: SessionOriginKind,
): string {
  const archiveKey = createSessionArchiveKey(session.id, session.originalPath);
  const workCopyName = createWorkCopyName(archiveKey, originKind);

  return join(vaultPath, 'verify', session.provider, workCopyName);
}

export function restorePathForManifest(
  vaultPath: string,
  manifest: SessionManifest,
  originKind: SessionOriginKind,
): string {
  const archiveKey = createSessionArchiveKey(manifest.sessionId, manifest.originalPath);
  const workCopyName = createWorkCopyName(archiveKey, originKind);

  return join(vaultPath, 'restore', manifest.provider, workCopyName);
}

function createWorkCopyName(archiveKey: string, originKind: SessionOriginKind): string {
  if (originKind == 'directory') {
    return archiveKey;
  }

  return `${archiveKey}.jsonl`;
}

// Two providers or projects can reuse a session id, so the key also carries a short hash of the
// original path. Two different sessions then never share an archive or manifest file.
// Existing archives are found by this key, so it must never change.
function createSessionArchiveKey(sessionId: string, originalPath: string): string {
  const pathDigest = createHash('sha256').update(originalPath).digest('hex');
  const originalPathHash = pathDigest.slice(0, ARCHIVE_KEY_HASH_LENGTH);
  const safeSessionId = createSafePathSegment(sessionId);

  return `${safeSessionId}-${originalPathHash}`;
}

function createSafePathSegment(unsafeSegment: string): string {
  let segment = replaceUnsafeRunsWithDash(unsafeSegment.toLowerCase());

  while (segment.startsWith('-')) {
    segment = segment.slice(1);
  }

  while (segment.endsWith('-')) {
    segment = segment.slice(0, -1);
  }

  // Nothing but dots, such as . or .., names a folder and not a file.
  const isEmptyOrOnlyDots = segment.split('.').join('') == '';

  if (isEmptyOrOnlyDots) {
    return 'session';
  }

  return segment;
}

// Each run of characters that are unsafe in a file name becomes one dash.
function replaceUnsafeRunsWithDash(segment: string): string {
  let safeSegment = '';
  let isInsideUnsafeRun = false;

  for (const character of segment) {
    if (SAFE_NAME_CHARACTERS.includes(character)) {
      safeSegment += character;
      isInsideUnsafeRun = false;
    } else if (isInsideUnsafeRun == false) {
      safeSegment += '-';
      isInsideUnsafeRun = true;
    }
  }

  return safeSegment;
}
