import { execFile } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import {
  ensureDirectory,
  ensureParentDirectory,
  hasSymbolicLink,
  movePath,
  removePath,
} from '../shared/file-system.js';
import { ARCHIVE_TOOL_TIMEOUT_MS, type CompressionAdapter } from './compression.js';
import { assertRestoredMatchesSource, readSha256Directory } from './hash.js';
import { placeRestoredSession } from './stub.js';

const DEFAULT_TAR_OUTPUT_MAX_BYTES = 1024 * 1024;
// A tar listing names every file in a session folder, so it can be far larger than the 1 MB default.
const TAR_LISTING_MAX_BYTES = 64 * 1024 * 1024;
const CURRENT_FOLDER_PREFIX = './';

const execFileAsync = promisify(execFile);

interface DirectoryRestoreRequest {
  readonly sessionId: string;
  readonly archivePath: string;
  readonly restoredPath: string;
  readonly originalPath: string;
  readonly expectedSha256: string;
  readonly compression: CompressionAdapter;
}

// The caller clears the original path first (an untouched stub is removed, an opened one is moved
// aside). This function never deletes anything at the original path.
export async function restoreDirectoryArchive(request: DirectoryRestoreRequest): Promise<void> {
  await ensureParentDirectory(request.restoredPath);
  await removePath(request.restoredPath);

  const restoredTarPath = `${request.restoredPath}.tar`;

  // The tar file and the extracted copy are work files. After placement the copy has moved,
  // so removing it then does nothing.
  try {
    await request.compression.decompress({
      archivePath: request.archivePath,
      restoredPath: restoredTarPath,
    });
    await extractTarArchive({ tarPath: restoredTarPath, destinationPath: request.restoredPath });

    const restoredSha256 = await readSha256Directory(request.restoredPath);

    assertRestoredMatchesSource({
      sessionId: request.sessionId,
      sourceSha256: request.expectedSha256,
      restoredSha256,
    });

    await placeRestoredSession(request.restoredPath, request.originalPath, 'directory');
  } finally {
    await removePath(restoredTarPath);
    await removePath(request.restoredPath);
  }

  const placedSha256 = await readSha256Directory(request.originalPath);

  assertRestoredMatchesSource({
    sessionId: request.sessionId,
    sourceSha256: request.expectedSha256,
    restoredSha256: placedSha256,
  });
}

export async function createTarArchive(request: {
  readonly sessionDirectoryPath: string;
  readonly tarPath: string;
}): Promise<void> {
  await ensureParentDirectory(request.tarPath);

  const parentFolder = dirname(request.sessionDirectoryPath);
  const folderName = basename(request.sessionDirectoryPath);

  // The ./ prefix keeps a folder name that starts with a dash from being read as a tar flag.
  const folderArgument = `${CURRENT_FOLDER_PREFIX}${folderName}`;

  await runTar(['-c', '-f', request.tarPath, '-C', parentFolder, folderArgument]);
}

export async function extractTarArchive(request: {
  readonly tarPath: string;
  readonly destinationPath: string;
}): Promise<void> {
  const parentFolder = dirname(request.destinationPath);
  const folderName = basename(request.destinationPath);
  const extractRoot = join(parentFolder, `.extract-${folderName}`);

  await ensureDirectory(parentFolder);
  await removePath(request.destinationPath);
  await removePath(extractRoot);
  await ensureDirectory(extractRoot);

  try {
    await extractCheckedTarArchive({
      tarPath: request.tarPath,
      destinationPath: request.destinationPath,
      extractRoot,
    });
  } finally {
    await removePath(extractRoot);
  }
}

async function extractCheckedTarArchive(request: {
  readonly tarPath: string;
  readonly destinationPath: string;
  readonly extractRoot: string;
}): Promise<void> {
  const { tarPath, destinationPath, extractRoot } = request;

  await assertTarNamesSafe(tarPath);
  await runTar(['-x', '-f', tarPath, '-C', extractRoot]);

  if (await hasSymbolicLink(extractRoot)) {
    throw new Error(`Tar archive ${tarPath} contains a symbolic link.`);
  }

  const extractedDirents = await readExtractedDirents(extractRoot);
  const [onlyChild] = extractedDirents;

  if (extractedDirents.length != 1 || onlyChild == null) {
    throw new Error(`expected one top-level entry in tar archive: ${tarPath}`);
  }

  const extractedPath = join(extractRoot, onlyChild.name);

  await removePath(destinationPath);
  await movePath(extractedPath, destinationPath);
}

// A session archive holds one folder. Any absolute name, .. part or second top-level name means
// the archive was not made by pack and could write outside the restore folder.
async function assertTarNamesSafe(tarPath: string): Promise<void> {
  const listing = await runTar(['-t', '-f', tarPath], TAR_LISTING_MAX_BYTES);
  const archivedNames = listing.split('\n').filter(function isNamedLine(line) {
    return line.length > 0;
  });
  const topLevelNames = new Set<string>();

  for (const archivedName of archivedNames) {
    const relativeName = removeCurrentFolderPrefixes(archivedName);

    if (relativeName == '' || relativeName == '.') {
      continue;
    }

    if (isAbsolute(relativeName)) {
      throw new Error(`Tar archive ${tarPath} has an absolute path: ${archivedName}`);
    }

    const nameParts = relativeName.split('/');

    if (nameParts.includes('..')) {
      throw new Error(`Tar archive ${tarPath} has a .. path: ${archivedName}`);
    }

    const [topLevelName = relativeName] = nameParts;
    topLevelNames.add(topLevelName);
  }

  if (topLevelNames.size != 1) {
    throw new Error(`expected one top-level entry in tar archive: ${tarPath}`);
  }
}

// tar adds ./ in front of names.
function removeCurrentFolderPrefixes(archivedName: string): string {
  let relativeName = archivedName;

  while (relativeName.startsWith(CURRENT_FOLDER_PREFIX)) {
    relativeName = relativeName.slice(CURRENT_FOLDER_PREFIX.length);
  }

  return relativeName;
}

async function runTar(
  argumentList: string[],
  maxOutputBytes = DEFAULT_TAR_OUTPUT_MAX_BYTES,
): Promise<string> {
  try {
    const finishedTar = await execFileAsync('tar', argumentList, {
      timeout: ARCHIVE_TOOL_TIMEOUT_MS,
      maxBuffer: maxOutputBytes,
    });

    return finishedTar.stdout;
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

async function readExtractedDirents(extractRoot: string): Promise<Dirent[]> {
  try {
    return await readdir(extractRoot, { withFileTypes: true });
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}
