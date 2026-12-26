import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, type Dirent, type Stats } from 'node:fs';
import {
  chmod,
  copyFile,
  cp,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import {
  type DiscoveredSession,
  type ProviderAdapter,
  type ProviderId,
  readProviderId,
  readSessionOriginKind,
  type SessionOriginKind,
} from './providers.js';

export interface CommandExit {
  // 0 ok, 1 failed, 2 bad usage. Watch passes a child process exit code through.
  readonly exitCode: number;
}

export const HOME_NOT_SET_CANCEL_MESSAGE =
  'HOME is not set. Agent Session Pack needs HOME to resolve vault and config paths (default ~/.agent-session-pack). Set HOME in your shell. No files changed.';

export function requireHome(homeOverride?: string): string | null {
  const home = homeOverride ?? readHomeFolder();

  if (home == null) {
    process.stderr.write(
      [
        'HOME is not set.',
        '',
        'Agent Session Pack needs HOME to resolve vault and config paths under your home directory',
        '(default: ~/.agent-session-pack). Export HOME in your shell environment.',
        '',
      ].join('\n'),
    );
    return null;
  }

  return home;
}

export function readHomeFolder(): string | undefined {
  return process.env.HOME;
}

const BYTES_PER_UNIT = 1024;
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

export function describeBytes(bytes: number): string {
  if (bytes < BYTES_PER_UNIT) {
    return `${bytes} B`;
  }

  let remainingBytes = bytes;
  let unitIndex = 0;

  while (remainingBytes >= BYTES_PER_UNIT && unitIndex < BYTE_UNITS.length - 1) {
    remainingBytes = remainingBytes / BYTES_PER_UNIT;
    unitIndex += 1;
  }

  const threeDigitsMinimum = 100;

  if (remainingBytes >= threeDigitsMinimum) {
    return `${remainingBytes.toFixed(0)} ${BYTE_UNITS[unitIndex]}`;
  }

  return `${remainingBytes.toFixed(1)} ${BYTE_UNITS[unitIndex]}`;
}

export function describeOptionalBytes(bytes: number | undefined, missingLabel: string): string {
  if (bytes == null) {
    return missingLabel;
  }

  return describeBytes(bytes);
}

export function describeOptionalPercent(percent: number | undefined, missingLabel: string): string {
  if (percent == null) {
    return missingLabel;
  }

  return `${percent.toFixed(1)}%`;
}

const WHOLE_PERCENT = 100;

export function sumSessionBytes(sessions: ReadonlyArray<DiscoveredSession>): number {
  function addSessionBytes(totalBytes: number, session: DiscoveredSession): number {
    return totalBytes + session.sizeBytes;
  }

  return sessions.reduce(addSessionBytes, 0);
}

export function calculateSavedPercent(originBytes: number, archiveBytes: number): number {
  if (originBytes == 0) {
    return 0;
  }

  return Number((WHOLE_PERCENT - (archiveBytes / originBytes) * WHOLE_PERCENT).toFixed(1));
}

export function describeTouched(touched: boolean): string {
  return touched ? 'yes' : 'no';
}

export function describeStatus(status: string, reason: string | undefined): string {
  if (reason == null) {
    return status;
  }

  return `${status} (${reason})`;
}

function isMissingPathError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const hasNoErrorCode = !('code' in error);
  if (hasNoErrorCode) {
    return false;
  }

  return error.code == 'ENOENT';
}

export async function readDirectoryDirents(directory: string): Promise<Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isMissingPathError(error)) {
      return [];
    }

    throw new Error(String(error), { cause: error });
  }
}

export async function measureOriginBytes(
  path: string,
  originKind?: SessionOriginKind,
): Promise<number> {
  const kind = await findOriginKind(path, originKind);

  if (kind == 'file') {
    const fileStat = await readStatPath(path);
    return fileStat.size;
  }

  return readDirectorySizeBytes(path);
}

export async function findOriginKind(
  path: string,
  originKind: SessionOriginKind | undefined,
): Promise<SessionOriginKind> {
  if (originKind != null) {
    return originKind;
  }

  try {
    const pathStat = await stat(path);
    const isPathDirectory = pathStat.isDirectory();
    return isPathDirectory ? 'directory' : 'file';
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export async function readDirectorySizeBytes(path: string): Promise<number> {
  let sizeBytes = 0;

  async function walk(directory: string): Promise<void> {
    const dirents = await readdir(directory, { withFileTypes: true });

    for (const dirent of dirents) {
      const childPath = join(directory, dirent.name);

      if (dirent.isDirectory()) {
        await walk(childPath);
        continue;
      }

      if (!dirent.isFile()) {
        continue;
      }

      const fileStat = await stat(childPath);
      sizeBytes += fileStat.size;
    }
  }

  try {
    await walk(path);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }

  return sizeBytes;
}

// Vault folders and files hold full session transcripts, so only the owner may read them.
export const PRIVATE_DIRECTORY_MODE = 0o700;

export const PRIVATE_FILE_MODE = 0o600;

export async function ensureParentDirectory(path: string): Promise<void> {
  await ensureDirectory(dirname(path));
}

export async function ensureDirectory(path: string): Promise<void> {
  try {
    await mkdir(path, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export async function removePath(path: string): Promise<void> {
  try {
    await rm(path, { force: true, recursive: true });
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export async function readStatPath(path: string): Promise<Stats> {
  try {
    return await stat(path);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export function readFileSystemErrorCode(error: unknown): string | null {
  if (typeof error != 'object') {
    return null;
  }

  if (error == null) {
    return null;
  }

  const hasNoErrorCode = !('code' in error);
  if (hasNoErrorCode) {
    return null;
  }

  return String(error.code);
}

export async function isPathPresent(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (readFileSystemErrorCode(error) == 'ENOENT') {
      return false;
    }

    throw new Error(String(error), { cause: error });
  }
}

const SHA256_ALGORITHM = 'sha256';

const HEX_ENCODING = 'hex';

function compareDirentNames(left: Dirent, right: Dirent): number {
  return left.name.localeCompare(right.name);
}

export async function readSha256File(path: string): Promise<string> {
  try {
    return await hashFile(path);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export async function readSha256Path(
  path: string,
  originKind?: SessionOriginKind,
): Promise<string> {
  const kind = await findOriginKind(path, originKind);

  if (kind == 'directory') {
    return readSha256Directory(path);
  }

  return readSha256File(path);
}

export async function readSha256Directory(path: string): Promise<string> {
  try {
    return await hashDirectoryTree(path);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

async function hashDirectoryTree(root: string): Promise<string> {
  const files: string[] = [];

  async function walk(directory: string): Promise<void> {
    const dirents = await readdir(directory, { withFileTypes: true });
    const sorted = [...dirents].sort(compareDirentNames);

    for (const dirent of sorted) {
      const childPath = join(directory, dirent.name);

      if (dirent.isDirectory()) {
        await walk(childPath);
        continue;
      }

      if (!dirent.isFile()) {
        continue;
      }

      files.push(childPath);
    }
  }

  await walk(root);

  const treeHash = createHash(SHA256_ALGORITHM);

  for (const filePath of files) {
    const relativePath = relative(root, filePath).split(sep).join('/');
    const fileDigest = await hashFile(filePath);
    treeHash.update(relativePath);
    treeHash.update('\0');
    treeHash.update(fileDigest);
    treeHash.update('\n');
  }

  return treeHash.digest(HEX_ENCODING);
}

function hashFile(path: string): Promise<string> {
  const hash = createHash(SHA256_ALGORITHM);

  function addChunk(chunk: Buffer | string): void {
    hash.update(chunk);
  }

  function waitForDigest(fulfill: (digest: string) => void, reject: (error: Error) => void): void {
    function fulfillWithDigest(): void {
      fulfill(hash.digest(HEX_ENCODING));
    }

    createReadStream(path).on('data', addChunk).on('error', reject).on('end', fulfillWithDigest);
  }

  return new Promise(waitForDigest);
}

// A link inside a session could point anywhere, so a session that holds one is never packed
// and an archive that unpacks one is never restored.
export async function hasSymbolicLink(path: string): Promise<boolean> {
  try {
    const pathStat = await lstat(path);

    if (pathStat.isSymbolicLink()) {
      return true;
    }

    if (!pathStat.isDirectory()) {
      return false;
    }

    const dirents = await readdir(path, { withFileTypes: true });

    for (const dirent of dirents) {
      if (dirent.isSymbolicLink()) {
        return true;
      }

      const isChildLinked =
        dirent.isDirectory() && (await hasSymbolicLink(join(path, dirent.name)));

      if (isChildLinked) {
        return true;
      }
    }

    return false;
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

const ZSTD_QUIET_FLAG = '-q';
const ZSTD_FORCE_FLAG = '-f';
const ZSTD_TARGET_FILE_FLAG = '-o';
// Every argument after this one is a path, even one that starts with a dash.
const END_OF_FLAGS = '--';

// A stuck zstd or tar must not hold the vault lock forever.
const ARCHIVE_TOOL_TIMEOUT_MS = 30 * 60 * 1000;

// A tar listing names every file in a session folder, so it can be far larger than the 1 MB default.
const TAR_LISTING_MAX_BYTES = 64 * 1024 * 1024;

const execFileAsync = promisify(execFile);

async function runZstd(argumentList: string[]): Promise<void> {
  try {
    await execFileAsync('zstd', argumentList, { timeout: ARCHIVE_TOOL_TIMEOUT_MS });
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export function createZstdCompression(): CompressionAdapter {
  async function compress(request: {
    uncompressedPath: string;
    archivePath: string;
  }): Promise<void> {
    // No force flag: zstd refuses to replace an archive that is already in the vault.
    await runZstd([
      '-9',
      '--long=27',
      ZSTD_QUIET_FLAG,
      ZSTD_TARGET_FILE_FLAG,
      request.archivePath,
      END_OF_FLAGS,
      request.uncompressedPath,
    ]);
  }

  async function decompress(request: { archivePath: string; restoredPath: string }): Promise<void> {
    await runZstd([
      '-d',
      ZSTD_QUIET_FLAG,
      ZSTD_FORCE_FLAG,
      ZSTD_TARGET_FILE_FLAG,
      request.restoredPath,
      END_OF_FLAGS,
      request.archivePath,
    ]);
  }

  return { compress, decompress };
}

export const ARCHIVED_STUB_KIND = 'agent-session-pack-archived-stub' as const;

const STUB_MARKER_FILE = '.agent-session-pack-archived.json';

const UTF8_ENCODING = 'utf8';

function isNotStubMarkerFile(name: string): boolean {
  return name != STUB_MARKER_FILE;
}

interface ArchivedStub {
  readonly agentSessionPack: typeof ARCHIVED_STUB_KIND;
  readonly version: 1;
  readonly sessionId: string;
  readonly provider: string;
  readonly sourceKind: SessionOriginKind;
}

export interface WriteArchivedStubRequest {
  readonly originalPath: string;
  readonly sessionId: string;
  readonly provider: ProviderId;
  readonly sourceKind: SessionOriginKind;
}

export async function writeArchivedStub(request: WriteArchivedStubRequest): Promise<void> {
  const stub: ArchivedStub = {
    agentSessionPack: ARCHIVED_STUB_KIND,
    version: 1,
    sessionId: request.sessionId,
    provider: request.provider,
    sourceKind: request.sourceKind,
  };
  const stubString = `${JSON.stringify(stub, null, 2)}\n`;
  // The flag refuses to write over anything that appeared at the path after the original was removed.
  const stubWriteFlags = { encoding: UTF8_ENCODING, flag: 'wx', mode: PRIVATE_FILE_MODE } as const;

  const isDirectoryOrigin = request.sourceKind == 'directory';

  try {
    if (isDirectoryOrigin) {
      await mkdir(request.originalPath, { recursive: true });
      await writeFile(join(request.originalPath, STUB_MARKER_FILE), stubString, stubWriteFlags);
      return;
    }

    await mkdir(dirname(request.originalPath), { recursive: true });
    await writeFile(request.originalPath, stubString, stubWriteFlags);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

// untouched: the stub is exactly as written. opened: the provider wrote new data into it.
export type ArchivedStubCondition = 'not-stub' | 'opened' | 'untouched';

// The stub is written with two-space indentation, so its closing brace sits alone on the last line.
const STUB_CLOSING_LINE = '\n}\n';

const STUB_HEAD_MAX_BYTES = 4096;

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

  const markerString = await readFile(join(path, STUB_MARKER_FILE), UTF8_ENCODING);

  if (!isStubDocument(markerString)) {
    return 'not-stub';
  }

  const names = await readdir(path);
  const hasNewEntries = names.some(isNotStubMarkerFile);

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
  const hasClosingLine = closingLineIndex != -1;

  if (!hasClosingLine) {
    return 'not-stub';
  }

  const stubString = fileHead.slice(0, closingLineIndex + STUB_CLOSING_LINE.length);

  if (!isStubDocument(stubString)) {
    return 'not-stub';
  }

  const hasAppendedData = pathStat.size > Buffer.byteLength(stubString, UTF8_ENCODING);

  if (hasAppendedData) {
    return 'opened';
  }

  return 'untouched';
}

async function readFileHead(path: string, maxBytes: number): Promise<string> {
  const fileHandle = await open(path, 'r');

  try {
    const headBuffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await fileHandle.read(headBuffer, 0, maxBytes, 0);

    return headBuffer.toString(UTF8_ENCODING, 0, bytesRead);
  } finally {
    await fileHandle.close();
  }
}

function isStubDocument(stubString: string): boolean {
  try {
    const parsed: { agentSessionPack?: string } = JSON.parse(stubString);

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
  const markerString = await readFile(markerPath, UTF8_ENCODING);
  await unlink(markerPath);

  try {
    await rmdir(path);
  } catch (error) {
    // A file appeared in the folder after the check. Put the marker back so the folder is
    // still seen as an opened stub, and its new data is kept by the next restore.
    await writeFile(markerPath, markerString, { flag: 'wx', mode: PRIVATE_FILE_MODE });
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
}

// The manifest is written to a staging file and then linked into place. A link never replaces an
// existing manifest, and a reader never sees a half-written one.
export async function writeSessionManifest(path: string, manifest: SessionManifest): Promise<void> {
  const stagingPath = `${path}.${process.pid}.staging`;

  try {
    await mkdir(dirname(path), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    await writeFile(stagingPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: 'wx',
      mode: PRIVATE_FILE_MODE,
    });
    await link(stagingPath, path);
  } catch (error) {
    throw new Error(`Could not write session manifest ${path}`, { cause: error });
  } finally {
    await rm(stagingPath, { force: true });
  }
}

export async function readSessionManifest(path: string): Promise<SessionManifest> {
  try {
    const manifestString = await readFile(path, 'utf8');
    const manifestDocument: unknown = JSON.parse(manifestString);
    return readSessionManifestDocument(manifestDocument);
  } catch (error) {
    throw new Error(`Could not read session manifest ${path}`, { cause: error });
  }
}

function readSessionManifestDocument(parsed: unknown): SessionManifest {
  const manifestFields = readManifestFields(parsed);

  const manifest: SessionManifest = {
    sessionId: readRequiredManifestString(manifestFields, 'sessionId'),
    provider: readManifestProvider(manifestFields.provider),
    title: readRequiredManifestString(manifestFields, 'title'),
    slug: readRequiredManifestString(manifestFields, 'slug'),
    originalPath: readRequiredManifestString(manifestFields, 'originalPath'),
    archivePath: readRequiredManifestString(manifestFields, 'archivePath'),
    sourceSha256: readRequiredManifestString(manifestFields, 'sourceSha256'),
    sourceBytes: readRequiredManifestNumber(manifestFields, 'sourceBytes'),
    archivedAt: readRequiredManifestString(manifestFields, 'archivedAt'),
  };

  return {
    ...manifest,
    ...readOptionalManifestFields(manifestFields),
  };
}

function readManifestFields(parsed: unknown): Record<string, unknown> {
  if (typeof parsed != 'object') {
    throw new Error('Session manifest must be an object.');
  }

  if (parsed == null) {
    throw new Error('Session manifest must be an object.');
  }

  const isArray = Array.isArray(parsed);

  if (isArray) {
    throw new Error('Session manifest must be an object.');
  }

  return parsed as Record<string, unknown>;
}

function readRequiredManifestString(
  manifestFields: Record<string, unknown>,
  fieldName: string,
): string {
  const field = manifestFields[fieldName];
  const isNotString = typeof field != 'string';

  if (isNotString) {
    throw new Error(`Session manifest field ${fieldName} must be a string.`);
  }

  if (field.length == 0) {
    throw new Error(`Session manifest field ${fieldName} must be a string.`);
  }

  return field;
}

function readRequiredManifestNumber(
  manifestFields: Record<string, unknown>,
  fieldName: string,
): number {
  const field = manifestFields[fieldName];
  if (typeof field != 'number') {
    throw new Error(`Session manifest field ${fieldName} must be a number.`);
  }

  if (Number.isFinite(field) == false) {
    throw new Error(`Session manifest field ${fieldName} must be a number.`);
  }

  return field;
}

function readManifestProvider(field: unknown): ProviderId {
  const isNotString = typeof field != 'string';

  if (isNotString) {
    throw new Error('Session manifest field provider must be a provider id.');
  }

  const providerId = readProviderId(field);
  if (providerId == null) {
    throw new Error('Session manifest field provider must be a provider id.');
  }

  return providerId;
}

function readOptionalManifestFields(
  manifestFields: Record<string, unknown>,
): Pick<SessionManifest, 'archiveBytes' | 'sourceKind'> {
  return {
    archiveBytes: readOptionalManifestNumber(manifestFields, 'archiveBytes'),
    sourceKind: readOptionalOriginKind(manifestFields),
  };
}

function readOptionalManifestNumber(
  manifestFields: Record<string, unknown>,
  fieldName: string,
): number | undefined {
  const isFieldMissing = Object.hasOwn(manifestFields, fieldName) == false;

  if (isFieldMissing) {
    return undefined;
  }

  return readRequiredManifestNumber(manifestFields, fieldName);
}

function readOptionalOriginKind(
  manifestFields: Record<string, unknown>,
): SessionOriginKind | undefined {
  const isFieldMissing = Object.hasOwn(manifestFields, 'sourceKind') == false;

  if (isFieldMissing) {
    return undefined;
  }

  const field = manifestFields.sourceKind;
  const isNotString = typeof field != 'string';

  if (isNotString) {
    throw new Error('Session manifest field sourceKind must be file or directory.');
  }

  const originKind = readSessionOriginKind(field);
  if (originKind == null) {
    throw new Error('Session manifest field sourceKind must be file or directory.');
  }

  return originKind;
}

export function listSessionManifestPaths(root: string): Promise<ReadonlyArray<string>> {
  return collectManifestPaths(root);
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

export type VaultSessionStatus = 'packed' | 'restored';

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
  const isArchiveInsideVault = isPathInsideOrSame(
    manifest.archivePath,
    join(vaultPath, 'archives'),
  );

  if (!isArchiveInsideVault) {
    throw new Error('Session manifest archivePath is outside the vault archives folder.');
  }

  const isOriginalPathAbsolute = isAbsolute(manifest.originalPath);

  if (!isOriginalPathAbsolute) {
    throw new Error('Session manifest originalPath must be an absolute path.');
  }

  const isOriginalPathNormal = normalize(manifest.originalPath) == manifest.originalPath;

  if (!isOriginalPathNormal) {
    throw new Error('Session manifest originalPath must not contain . or .. parts.');
  }
}

const warnedManifestPaths = new Set<string>();

function warnSkippedManifest(manifestPath: string, error: unknown): void {
  const hasWarned = warnedManifestPaths.has(manifestPath);

  if (hasWarned) {
    return;
  }

  warnedManifestPaths.add(manifestPath);
  const printablePath = removeTerminalControlCharacters(manifestPath);
  const printableReason = removeTerminalControlCharacters(pickErrorMessage(error));
  process.stderr.write(`Skipped session manifest ${printablePath}: ${printableReason}\n`);
}

// A manifest file name or field can hold any character. Escape codes printed as they are could
// change what the terminal shows, so they are removed first.
export function removeTerminalControlCharacters(message: string): string {
  // Matches Unicode control characters: C0 codes, DEL and C1 codes.
  const terminalControlCharacter = /\p{Cc}/gu;

  return message.replace(terminalControlCharacter, '');
}

export function pickErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const causeMessage = pickCauseMessage(error.cause);

    if (causeMessage == null) {
      return error.message;
    }

    return `${error.message} (${causeMessage})`;
  }

  return String(error);
}

function pickCauseMessage(cause: unknown): string | null {
  if (cause instanceof Error) {
    return cause.message;
  }

  return null;
}

export function isPathInsideOrSame(path: string, parentPath: string): boolean {
  const relativePath = relative(resolve(parentPath), resolve(path));

  if (relativePath.length == 0) {
    return true;
  }

  const isAboveParent = relativePath == '..' || relativePath.startsWith(`..${sep}`);

  if (isAboveParent) {
    return false;
  }

  return !isAbsolute(relativePath);
}

async function collectManifestPaths(root: string): Promise<ReadonlyArray<string>> {
  const dirents = await readDirectoryDirents(root);
  const paths: string[] = [];

  for (const dirent of dirents) {
    const childPath = join(root, dirent.name);

    if (dirent.isDirectory()) {
      paths.push(...(await collectManifestPaths(childPath)));
      continue;
    }

    if (!dirent.isFile()) {
      continue;
    }

    // Manifests are the only .json files in the vault manifests folder.
    if (!dirent.name.endsWith('.json')) {
      continue;
    }

    paths.push(childPath);
  }

  return paths;
}

const VERIFY_FOLDER = 'verify';

const RESTORE_FOLDER = 'restore';

const JSONL_EXTENSION = '.jsonl';

export function createDefaultVaultPath(home: string): string {
  return join(home, '.agent-session-pack');
}

export function archivePathForSession(
  vaultPath: string,
  session: DiscoveredSession,
  originKind: SessionOriginKind,
): string {
  const archiveKey = createSessionArchiveKey(session.id, session.originalPath);
  const archiveFolder = join(vaultPath, 'archives', session.provider);
  const isOriginDirectory = originKind == 'directory';

  if (isOriginDirectory) {
    return join(archiveFolder, `${archiveKey}.tar.zst`);
  }

  return join(archiveFolder, `${archiveKey}.jsonl.zst`);
}

export function createSessionManifestPath(vaultPath: string, session: DiscoveredSession): string {
  const archiveKey = createSessionArchiveKey(session.id, session.originalPath);

  return join(vaultPath, 'manifests', session.provider, `${archiveKey}.json`);
}

export function createSessionVerificationPath(
  vaultPath: string,
  session: DiscoveredSession,
  originKind: SessionOriginKind,
): string {
  const archiveKey = createSessionArchiveKey(session.id, session.originalPath);
  const verifyFolder = join(vaultPath, VERIFY_FOLDER, session.provider);
  const isOriginDirectory = originKind == 'directory';

  if (isOriginDirectory) {
    return join(verifyFolder, archiveKey);
  }

  return join(verifyFolder, `${archiveKey}${JSONL_EXTENSION}`);
}

export function restorePathForManifest(
  vaultPath: string,
  manifest: SessionManifest,
  originKind: SessionOriginKind,
): string {
  const archiveKey = createSessionArchiveKey(manifest.sessionId, manifest.originalPath);
  const restoreFolder = join(vaultPath, RESTORE_FOLDER, manifest.provider);
  const isOriginDirectory = originKind == 'directory';

  if (isOriginDirectory) {
    return join(restoreFolder, archiveKey);
  }

  return join(restoreFolder, `${archiveKey}${JSONL_EXTENSION}`);
}

const ARCHIVE_KEY_HASH_LENGTH = 12;

// Two providers or projects can reuse a session id, so the key also carries a short hash of the
// original path. Two different sessions then never share an archive or manifest file.
function createSessionArchiveKey(sessionId: string, originalPath: string): string {
  const originalPathHash = createHash(SHA256_ALGORITHM)
    .update(originalPath)
    .digest(HEX_ENCODING)
    .slice(0, ARCHIVE_KEY_HASH_LENGTH);

  return `${createSafePathSegment(sessionId)}-${originalPathHash}`;
}

function createSafePathSegment(unsafeSegment: string): string {
  // Matches every run of characters outside a-z, 0-9, dot, underscore and dash.
  const unsafeCharacters = /[^a-z0-9._-]+/g;
  // Matches dashes at the start or end of the segment.
  const edgeDashes = /^-+|-+$/g;
  // Matches a segment made only of dots, such as . or .., which names a folder, not a file.
  const onlyDots = /^\.+$/;
  const segment = unsafeSegment
    .toLowerCase()
    .replace(unsafeCharacters, '-')
    .replace(edgeDashes, '');

  const hasNoUsableName = segment.length == 0 || onlyDots.test(segment);

  if (hasNoUsableName) {
    return 'session';
  }

  return segment;
}

const VAULT_LOCK_FILE = 'vault.lock';

const heldVaultLocks = new Set<string>();

// Only one run may change the vault at a time. Two runs packing or restoring the same session
// could each remove what the other just wrote. A nested call from the same run reuses the lock.
export async function withVaultLock<LockedWork>(
  vaultPath: string,
  work: () => Promise<LockedWork>,
): Promise<LockedWork> {
  const lockPath = join(resolve(vaultPath), VAULT_LOCK_FILE);
  const isAlreadyHeld = heldVaultLocks.has(lockPath);

  if (isAlreadyHeld) {
    return work();
  }

  const lockToken = await lockVault(vaultPath, lockPath);
  heldVaultLocks.add(lockPath);

  try {
    return await work();
  } finally {
    heldVaultLocks.delete(lockPath);
    await releaseVaultLock(lockPath, lockToken);
  }
}

// Returns the token written into the lock, so the run removes only a lock it still owns.
async function lockVault(vaultPath: string, lockPath: string): Promise<string> {
  await ensureDirectory(vaultPath);
  await chmod(vaultPath, PRIVATE_DIRECTORY_MODE);

  const lockToken = `${process.pid} ${randomUUID()}\n`;
  const isLockCreated = await createLockFile(lockPath, lockToken);

  if (isLockCreated) {
    return lockToken;
  }

  await assertLockHolderEnded(lockPath);

  // Two runs may both find the same ended holder. Only the run that creates the takeover file
  // may remove the old lock, so one run can never remove a lock another run just took.
  const takeoverPath = `${lockPath}.takeover`;
  const isTakeoverCreated = await createLockFile(takeoverPath, lockToken);

  if (!isTakeoverCreated) {
    throw new Error(
      `Another agent-session-pack run is taking over the vault lock. Try again, or delete ${takeoverPath} if no run is active.`,
    );
  }

  try {
    await assertLockHolderEnded(lockPath);
    await rm(lockPath, { force: true });
    const isLockCreatedAfterCleanup = await createLockFile(lockPath, lockToken);

    if (!isLockCreatedAfterCleanup) {
      throw new Error(`Another agent-session-pack run took the vault lock ${lockPath}. Try again.`);
    }
  } finally {
    await rm(takeoverPath, { force: true });
  }

  return lockToken;
}

async function assertLockHolderEnded(lockPath: string): Promise<void> {
  const holderPid = await readLockHolderPid(lockPath);
  const isHolderRunning = isProcessRunning(holderPid);

  if (isHolderRunning) {
    throw new Error(
      `Another agent-session-pack run is changing the vault (pid ${holderPid}). Wait for it to finish, or delete ${lockPath} if no run is active.`,
    );
  }
}

async function releaseVaultLock(lockPath: string, lockToken: string): Promise<void> {
  let currentLockToken: string;

  try {
    currentLockToken = await readFile(lockPath, UTF8_ENCODING);
  } catch {
    return;
  }

  const isLockStillOwned = currentLockToken == lockToken;

  if (isLockStillOwned) {
    await rm(lockPath, { force: true });
  }
}

// The token is written to a staging file first and then linked into place, so another run never
// reads a lock that exists but is still empty and mistakes it for a stale one.
async function createLockFile(lockPath: string, lockToken: string): Promise<boolean> {
  const stagingPath = `${lockPath}.${randomUUID()}`;

  try {
    await writeFile(stagingPath, lockToken, { flag: 'wx', mode: PRIVATE_FILE_MODE });
    await link(stagingPath, lockPath);
    return true;
  } catch (error) {
    const isLockTaken = readFileSystemErrorCode(error) == 'EEXIST';

    if (isLockTaken) {
      return false;
    }

    throw new Error(`Could not create vault lock ${lockPath}`, { cause: error });
  } finally {
    await rm(stagingPath, { force: true });
  }
}

async function readLockHolderPid(lockPath: string): Promise<number | null> {
  try {
    const lockString = await readFile(lockPath, UTF8_ENCODING);
    const holderPid = Number.parseInt(lockString, 10);
    const isPidValid = Number.isInteger(holderPid) && holderPid > 0;

    if (isPidValid) {
      return holderPid;
    }

    return null;
  } catch {
    return null;
  }
}

function isProcessRunning(pid: number | null): boolean {
  if (pid == null) {
    return false;
  }

  try {
    // Signal 0 sends nothing; it only checks that the process exists.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const isOwnedByAnotherUser = readFileSystemErrorCode(error) == 'EPERM';

    return isOwnedByAnotherUser;
  }
}

const TAR_BINARY = 'tar';

const TAR_EXTENSION = '.tar';

const TAR_FILE_FLAG = '-f';

const TAR_CHANGE_DIR_FLAG = '-C';

const execFileAsyncWriter = promisify(execFile);

interface CompressionRequest {
  readonly uncompressedPath: string;
  readonly archivePath: string;
}

interface DecompressionRequest {
  readonly archivePath: string;
  readonly restoredPath: string;
}

export interface CompressionAdapter {
  readonly compress: (request: CompressionRequest) => Promise<void>;
  readonly decompress: (request: DecompressionRequest) => Promise<void>;
}

export interface ArchiveWriteRequest {
  readonly sessionId: string;
  readonly sessionPath: string;
  readonly archivePath: string;
  readonly restoredPath: string;
  readonly apply: boolean;
  readonly compression: CompressionAdapter;
  readonly sourceKind?: SessionOriginKind;
}

export interface VerifiedArchive {
  readonly sessionId: string;
  readonly archivePath: string;
  readonly sourceSha256: string;
  readonly restoredSha256: string;
  readonly sourceBytes: number;
  readonly archiveBytes: number;
  readonly removedOriginal: boolean;
  readonly sourceKind: SessionOriginKind;
}

export async function writeVerifiedArchive(request: ArchiveWriteRequest): Promise<VerifiedArchive> {
  const originKind = await findOriginKind(request.sessionPath, request.sourceKind);

  if (originKind == 'directory') {
    return writeVerifiedDirectoryArchive(request);
  }

  return writeVerifiedFileArchive(request);
}

export async function removeOriginalSession(path: string): Promise<void> {
  try {
    // lstat looks at the link itself, so a session path swapped for a link after it was hashed
    // is refused instead of followed.
    const pathStat = await lstat(path);
    const isSymbolicLink = pathStat.isSymbolicLink();

    if (isSymbolicLink) {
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
  const isSymbolicLink = pathStat.isSymbolicLink();

  if (isSymbolicLink) {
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

async function writeVerifiedFileArchive(request: ArchiveWriteRequest): Promise<VerifiedArchive> {
  await ensureParentDirectory(request.archivePath);
  await ensureParentDirectory(request.restoredPath);

  const originStat = await readStatPath(request.sessionPath);
  const originSha256 = await readSha256File(request.sessionPath);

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

  const isRestoreMismatched = originSha256 != restoredSha256;

  if (isRestoreMismatched) {
    throwVerificationMismatch({
      sessionId: request.sessionId,
      sourceSha256: originSha256,
      restoredSha256,
    });
  }

  const archiveStat = await readStatPath(request.archivePath);

  const isRemovalRequested = request.apply == true;

  if (isRemovalRequested) {
    await removeOriginalSession(request.sessionPath);
  }

  return {
    sessionId: request.sessionId,
    archivePath: request.archivePath,
    sourceSha256: originSha256,
    restoredSha256,
    sourceBytes: originStat.size,
    archiveBytes: archiveStat.size,
    removedOriginal: request.apply,
    sourceKind: 'file',
  };
}

async function writeVerifiedDirectoryArchive(
  request: ArchiveWriteRequest,
): Promise<VerifiedArchive> {
  await ensureParentDirectory(request.archivePath);
  await ensureDirectory(request.restoredPath);
  await removePath(request.restoredPath);
  await ensureParentDirectory(request.restoredPath);

  const originBytes = await readDirectorySizeBytes(request.sessionPath);
  const originSha256 = await readSha256Directory(request.sessionPath);
  const tarPath = `${request.archivePath}${TAR_EXTENSION}`;
  const restoredTarPath = `${request.restoredPath}${TAR_EXTENSION}`;

  let restoredSha256: string;

  // The plain tar files are only steps on the way, so they go even when a step fails.
  try {
    await createTarArchive({
      sessionDirectoryPath: request.sessionPath,
      tarPath,
    });
    await request.compression.compress({
      uncompressedPath: tarPath,
      archivePath: request.archivePath,
    });
    await chmod(request.archivePath, PRIVATE_FILE_MODE);
    await request.compression.decompress({
      archivePath: request.archivePath,
      restoredPath: restoredTarPath,
    });
    await extractTarArchive({
      tarPath: restoredTarPath,
      destinationPath: request.restoredPath,
    });

    restoredSha256 = await readSha256Directory(request.restoredPath);
  } finally {
    await removePath(tarPath);
    await removePath(restoredTarPath);
  }

  const isRestoreMismatched = originSha256 != restoredSha256;

  if (isRestoreMismatched) {
    throwVerificationMismatch({
      sessionId: request.sessionId,
      sourceSha256: originSha256,
      restoredSha256,
    });
  }

  const archiveStat = await readStatPath(request.archivePath);

  const isRemovalRequested = request.apply == true;

  if (isRemovalRequested) {
    await removeOriginalSession(request.sessionPath);
  }

  return {
    sessionId: request.sessionId,
    archivePath: request.archivePath,
    sourceSha256: originSha256,
    restoredSha256,
    sourceBytes: originBytes,
    archiveBytes: archiveStat.size,
    removedOriginal: request.apply,
    sourceKind: 'directory',
  };
}

export interface DirectoryRestoreRequest {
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

  const restoredTarPath = `${request.restoredPath}${TAR_EXTENSION}`;

  // The tar file and the extracted copy are work files. After placement the copy has moved,
  // so removing it then does nothing.
  try {
    await request.compression.decompress({
      archivePath: request.archivePath,
      restoredPath: restoredTarPath,
    });
    await extractTarArchive({
      tarPath: restoredTarPath,
      destinationPath: request.restoredPath,
    });

    const restoredSha256 = await readSha256Directory(request.restoredPath);

    const isRestoreMismatched = restoredSha256 != request.expectedSha256;

    if (isRestoreMismatched) {
      throwVerificationMismatch({
        sessionId: request.sessionId,
        sourceSha256: request.expectedSha256,
        restoredSha256,
      });
    }

    await placeRestoredSession(request.restoredPath, request.originalPath, 'directory');
  } finally {
    await removePath(restoredTarPath);
    await removePath(request.restoredPath);
  }

  const originalSha256 = await readSha256Directory(request.originalPath);

  if (originalSha256 != request.expectedSha256) {
    throwVerificationMismatch({
      sessionId: request.sessionId,
      sourceSha256: request.expectedSha256,
      restoredSha256: originalSha256,
    });
  }
}

function throwVerificationMismatch(mismatch: {
  readonly sessionId: string;
  readonly sourceSha256: string;
  readonly restoredSha256: string;
}): never {
  throw new Error(
    `Archive verification failed for session ${mismatch.sessionId}: source ${mismatch.sourceSha256} does not match restored ${mismatch.restoredSha256}`,
  );
}

async function createTarArchive(request: {
  readonly sessionDirectoryPath: string;
  readonly tarPath: string;
}): Promise<void> {
  await ensureParentDirectory(request.tarPath);

  try {
    // The ./ prefix keeps a folder name that starts with a dash from being read as a tar flag.
    await execFileAsyncWriter(
      TAR_BINARY,
      [
        '-c',
        TAR_FILE_FLAG,
        request.tarPath,
        TAR_CHANGE_DIR_FLAG,
        dirname(request.sessionDirectoryPath),
        `./${basename(request.sessionDirectoryPath)}`,
      ],
      { timeout: ARCHIVE_TOOL_TIMEOUT_MS },
    );
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

async function extractTarArchive(request: {
  readonly tarPath: string;
  readonly destinationPath: string;
}): Promise<void> {
  const parent = dirname(request.destinationPath);
  const leaf = basename(request.destinationPath);
  const extractRoot = join(parent, `.extract-${leaf}`);

  await ensureDirectory(parent);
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
  const extractRoot = request.extractRoot;
  await assertTarNamesSafe(request.tarPath);

  try {
    await execFileAsyncWriter(
      TAR_BINARY,
      ['-x', TAR_FILE_FLAG, request.tarPath, TAR_CHANGE_DIR_FLAG, extractRoot],
      { timeout: ARCHIVE_TOOL_TIMEOUT_MS },
    );
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }

  const hasExtractedLink = await hasSymbolicLink(extractRoot);

  if (hasExtractedLink) {
    throw new Error(`Tar archive ${request.tarPath} contains a symbolic link.`);
  }

  const extractedDirents = await readExtractedDirents(extractRoot);
  const onlyChild = extractedDirents[0];

  const singleChildMessage = `expected one top-level entry in tar archive: ${request.tarPath}`;
  const hasWrongChildCount = extractedDirents.length != 1;
  const hasNoChild = onlyChild == null;

  if (hasWrongChildCount) {
    throw new Error(singleChildMessage);
  }

  if (hasNoChild) {
    throw new Error(singleChildMessage);
  }

  const extractedPath = join(extractRoot, onlyChild.name);
  await removePath(request.destinationPath);
  await movePath(extractedPath, request.destinationPath);
}

// A session archive holds one folder. Any absolute name, .. part or second top-level name means
// the archive was not made by pack and could write outside the restore folder.
async function assertTarNamesSafe(tarPath: string): Promise<void> {
  const archivedNames = await listTarNames(tarPath);
  const topLevelNames = new Set<string>();

  for (const archivedName of archivedNames) {
    // Matches the ./ prefixes tar adds in front of names.
    const leadingCurrentFolder = /^(\.\/)+/;
    const relativeName = archivedName.replace(leadingCurrentFolder, '');
    const isCurrentFolderOnly = relativeName.length == 0 || relativeName == '.';

    if (isCurrentFolderOnly) {
      continue;
    }

    const isNameAbsolute = isAbsolute(relativeName);

    if (isNameAbsolute) {
      throw new Error(`Tar archive ${tarPath} has an absolute path: ${archivedName}`);
    }

    const nameParts = relativeName.split('/');
    const hasParentPart = nameParts.includes('..');

    if (hasParentPart) {
      throw new Error(`Tar archive ${tarPath} has a .. path: ${archivedName}`);
    }

    topLevelNames.add(nameParts[0] ?? relativeName);
  }

  const hasOneTopLevelName = topLevelNames.size == 1;

  if (!hasOneTopLevelName) {
    throw new Error(`expected one top-level entry in tar archive: ${tarPath}`);
  }
}

async function listTarNames(tarPath: string): Promise<string[]> {
  try {
    const listing = await execFileAsyncWriter(TAR_BINARY, ['-t', TAR_FILE_FLAG, tarPath], {
      timeout: ARCHIVE_TOOL_TIMEOUT_MS,
      maxBuffer: TAR_LISTING_MAX_BYTES,
    });

    return listing.stdout.split('\n').filter(function isNamedLine(line) {
      return line.length > 0;
    });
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

async function isRenameFailing(originPath: string, destinationPath: string): Promise<boolean> {
  try {
    await rename(originPath, destinationPath);
    return false;
  } catch {
    return true;
  }
}

async function movePath(originPath: string, destinationPath: string): Promise<void> {
  await ensureParentDirectory(destinationPath);
  await removePath(destinationPath);

  // A rename fails across devices, so copy and delete the source instead.
  if (await isRenameFailing(originPath, destinationPath)) {
    try {
      await cp(originPath, destinationPath, { recursive: true });
    } catch (error) {
      throw new Error(String(error), { cause: error });
    }

    await removePath(originPath);
  }
}

function copyOriginToArchive(request: {
  uncompressedPath: string;
  archivePath: string;
}): Promise<void> {
  // The flag refuses to replace an archive that is already in the vault.
  return copyFile(request.uncompressedPath, request.archivePath, constants.COPYFILE_EXCL);
}

function copyArchiveToRestored(request: {
  archivePath: string;
  restoredPath: string;
}): Promise<void> {
  return copyFile(request.archivePath, request.restoredPath);
}

export const copyCompression: CompressionAdapter = {
  compress: copyOriginToArchive,
  decompress: copyArchiveToRestored,
};

export interface ArchiveProviderRequest {
  readonly id: ProviderAdapter['id'];
  readonly mode: ProviderAdapter['mode'];
  readonly rootRelative: string;
  readonly discover: ProviderAdapter['discover'];
}

export function createArchiveProvider(request: ArchiveProviderRequest): ProviderAdapter {
  function listDefaultRoots(home: string): string[] {
    return [join(home, request.rootRelative)];
  }

  return {
    id: request.id,
    label: request.id,
    mode: request.mode,
    defaultRoots: listDefaultRoots,
    discover: request.discover,
  };
}

export interface WriteColdSessionDetails {
  home: string;
  relativeDir: string;
  fileName: string;
  sessionJsonl: string;
  modifiedAt: Date;
}

export async function writeColdSession({
  home,
  relativeDir,
  fileName,
  sessionJsonl,
  modifiedAt,
}: WriteColdSessionDetails): Promise<{ readonly path: string; readonly sessionJsonl: string }> {
  const sessionDir = join(home, relativeDir);
  const sessionPath = join(sessionDir, fileName);

  try {
    await mkdir(sessionDir, { recursive: true });
    await writeFile(sessionPath, sessionJsonl);
    await utimes(sessionPath, modifiedAt, modifiedAt);
  } catch (error) {
    throw new Error(`Could not write cold session ${sessionPath}`, { cause: error });
  }

  return {
    path: sessionPath,
    sessionJsonl,
  };
}

export async function writeSessionDirectory(root: string): Promise<string> {
  const originPath = join(root, 'session-dir');

  try {
    await mkdir(join(originPath, 'nested'), { recursive: true });
    await writeFile(join(originPath, 'summary.json'), '{"title":"dir session"}\n');
    await writeFile(join(originPath, 'updates.jsonl'), '{"type":"user","text":"hello"}\n');
    await writeFile(join(originPath, 'nested', 'call.log'), 'log-bytes\n');
  } catch (error) {
    throw new Error(`Could not write session directory ${originPath}`, { cause: error });
  }

  return originPath;
}
