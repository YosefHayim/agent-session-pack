import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ProviderId, SessionOriginKind } from '../providers/types.js';
import {
  ensureParentDirectory,
  movePath,
  PRIVATE_FILE_MODE,
  readFileHead,
  removePath,
} from '../shared/file-system.js';

export const ARCHIVED_STUB_KIND = 'agent-session-pack-archived-stub';

const STUB_MARKER_FILE = '.agent-session-pack-archived.json';
// The stub is written with two-space indentation, so its closing brace sits alone on the last line.
const STUB_CLOSING_LINE = '\n}\n';
const STUB_HEAD_MAX_BYTES = 4096;

// untouched: the stub is exactly as written. opened: the provider wrote new data into it.
type ArchivedStubCondition = 'not-stub' | 'opened' | 'untouched';

interface WriteArchivedStubRequest {
  readonly originalPath: string;
  readonly sessionId: string;
  readonly provider: ProviderId;
  readonly sourceKind: SessionOriginKind;
}

export async function writeArchivedStub(request: WriteArchivedStubRequest): Promise<void> {
  const stub = {
    agentSessionPack: ARCHIVED_STUB_KIND,
    version: 1,
    sessionId: request.sessionId,
    provider: request.provider,
    sourceKind: request.sourceKind,
  };
  const stubText = `${JSON.stringify(stub, null, 2)}\n`;
  let stubFolder = dirname(request.originalPath);
  let stubPath = request.originalPath;

  if (request.sourceKind == 'directory') {
    stubFolder = request.originalPath;
    stubPath = join(request.originalPath, STUB_MARKER_FILE);
  }

  try {
    await mkdir(stubFolder, { recursive: true });
    // The flag refuses to write over anything that appeared at the path after the original was removed.
    await writeFile(stubPath, stubText, { encoding: 'utf8', flag: 'wx', mode: PRIVATE_FILE_MODE });
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export async function findArchivedStubCondition(
  path: string,
  originKind: SessionOriginKind,
): Promise<ArchivedStubCondition> {
  try {
    const pathStat = await lstat(path);

    if (originKind == 'directory') {
      return await findDirectoryStubCondition(path, pathStat);
    }

    return await findFileStubCondition(path, pathStat);
  } catch {
    return 'not-stub';
  }
}

async function findDirectoryStubCondition(
  path: string,
  pathStat: Stats,
): Promise<ArchivedStubCondition> {
  if (!pathStat.isDirectory()) {
    return 'not-stub';
  }

  const markerText = await readFile(join(path, STUB_MARKER_FILE), 'utf8');

  if (!isStubDocument(markerText)) {
    return 'not-stub';
  }

  const names = await readdir(path);
  const hasNewEntries = names.some(function isNotStubMarker(name) {
    return name != STUB_MARKER_FILE;
  });

  if (hasNewEntries) {
    return 'opened';
  }

  return 'untouched';
}

async function findFileStubCondition(
  path: string,
  pathStat: Stats,
): Promise<ArchivedStubCondition> {
  if (!pathStat.isFile()) {
    return 'not-stub';
  }

  const fileHead = await readFileHead(path, STUB_HEAD_MAX_BYTES);
  const closingLineIndex = fileHead.indexOf(STUB_CLOSING_LINE);

  if (closingLineIndex == -1) {
    return 'not-stub';
  }

  const stubText = fileHead.slice(0, closingLineIndex + STUB_CLOSING_LINE.length);

  if (!isStubDocument(stubText)) {
    return 'not-stub';
  }

  const hasAppendedData = pathStat.size > Buffer.byteLength(stubText, 'utf8');

  if (hasAppendedData) {
    return 'opened';
  }

  return 'untouched';
}

function isStubDocument(stubText: string): boolean {
  try {
    const parsed: { agentSessionPack?: string } = JSON.parse(stubText);

    return parsed.agentSessionPack == ARCHIVED_STUB_KIND;
  } catch {
    return false;
  }
}

// Removes a stub nobody wrote into. rmdir fails when the folder gained a file in the meantime,
// so new data is never deleted.
export async function removeUntouchedStub(
  path: string,
  originKind: SessionOriginKind,
): Promise<void> {
  try {
    if (originKind == 'directory') {
      await removeUntouchedDirectoryStub(path);
      return;
    }

    await unlink(path);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

async function removeUntouchedDirectoryStub(path: string): Promise<void> {
  const markerPath = join(path, STUB_MARKER_FILE);
  const markerText = await readFile(markerPath, 'utf8');
  await unlink(markerPath);

  try {
    await rmdir(path);
  } catch (error) {
    // A file appeared in the folder after the check. Put the marker back so the folder is
    // still seen as an opened stub, and its new data is kept by the next restore.
    await writeFile(markerPath, markerText, { flag: 'wx', mode: PRIVATE_FILE_MODE });
    throw error;
  }
}

// The provider wrote into the stub after it was archived. That new data moves to a sibling
// path, so the archive can be restored in place and nothing is lost.
export async function moveOpenedStubAside(
  path: string,
  originKind: SessionOriginKind,
): Promise<string> {
  const conflictCopyPath = createConflictCopyPath(path);

  try {
    if (originKind == 'directory') {
      // The random part of the name means no folder is already there to be replaced.
      await rename(path, conflictCopyPath);
      await rm(join(conflictCopyPath, STUB_MARKER_FILE), { force: true });
      return conflictCopyPath;
    }

    // A link never replaces a file, unlike rename.
    await link(path, conflictCopyPath);
    await unlink(path);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }

  return conflictCopyPath;
}

function createConflictCopyPath(path: string): string {
  // Colons are not allowed in file names on every system, so the time uses dashes.
  const conflictTime = new Date().toISOString().replaceAll(':', '-');
  const conflictSuffix = randomUUID().slice(0, 8);

  return `${path}.asp-conflict-${conflictTime}-${conflictSuffix}`;
}

// The restored copy waits next to the original path, so the last step is a link or rename in one
// folder. A link never replaces a file a provider created in the meantime.
export async function placeRestoredSession(
  restoredPath: string,
  originalPath: string,
  originKind: SessionOriginKind,
): Promise<void> {
  const stagingPath = `${originalPath}.asp-restore-${randomUUID()}`;

  await ensureParentDirectory(originalPath);
  await movePath(restoredPath, stagingPath);

  try {
    if (originKind == 'directory') {
      await rename(stagingPath, originalPath);
      return;
    }

    await link(stagingPath, originalPath);
  } catch (error) {
    await removePath(stagingPath);
    throw new Error(`Could not restore ${originalPath}: a new file or folder is already there.`, {
      cause: error,
    });
  }

  await removePath(stagingPath);
}
