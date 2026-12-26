import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { SessionOriginKind } from '../providers/types.js';
import { findOriginKind } from './origin.js';

export async function readSha256File(path: string): Promise<string> {
  const fileHash = createHash('sha256');

  for await (const chunk of createReadStream(path)) {
    fileHash.update(chunk);
  }

  return fileHash.digest('hex');
}

export async function readSha256FileStart(path: string, byteCount: number): Promise<string> {
  const startHash = createHash('sha256');

  if (byteCount == 0) {
    return startHash.digest('hex');
  }

  // The end position is included, so the last byte is one before the count.
  for await (const chunk of createReadStream(path, { end: byteCount - 1 })) {
    startHash.update(chunk);
  }

  return startHash.digest('hex');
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

// Saved manifests hold this hash, so the file order and the separators must never change.
export async function readSha256Directory(path: string): Promise<string> {
  const filePaths = await listFilesInNameOrder(path);
  const treeHash = createHash('sha256');

  for (const filePath of filePaths) {
    const relativePath = relative(path, filePath).split(sep).join('/');
    const fileDigest = await readSha256File(filePath);
    treeHash.update(relativePath);
    treeHash.update('\0');
    treeHash.update(fileDigest);
    treeHash.update('\n');
  }

  return treeHash.digest('hex');
}

export function assertRestoredMatchesSource(checksums: {
  readonly sessionId: string;
  readonly sourceSha256: string;
  readonly restoredSha256: string;
}): void {
  if (checksums.sourceSha256 != checksums.restoredSha256) {
    throw new Error(
      `Archive verification failed for session ${checksums.sessionId}: source ${checksums.sourceSha256} does not match restored ${checksums.restoredSha256}`,
    );
  }
}

async function listFilesInNameOrder(directory: string): Promise<string[]> {
  const dirents = await readdir(directory, { withFileTypes: true });

  dirents.sort(function compareNames(left, right) {
    return left.name.localeCompare(right.name);
  });

  const filePaths: string[] = [];

  for (const dirent of dirents) {
    const childPath = join(directory, dirent.name);

    if (dirent.isDirectory()) {
      for (const nestedPath of await listFilesInNameOrder(childPath)) {
        filePaths.push(nestedPath);
      }
    } else if (dirent.isFile()) {
      filePaths.push(childPath);
    }
  }

  return filePaths;
}
