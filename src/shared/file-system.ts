import type { Dirent, Stats } from 'node:fs';
import { cp, lstat, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

// Vault folders and files hold full session transcripts, so only the owner may read them.
export const PRIVATE_DIRECTORY_MODE = 0o700;

export const PRIVATE_FILE_MODE = 0o600;

export async function readDirectoryDirents(directory: string): Promise<Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && readFileSystemErrorCode(error) == 'ENOENT') {
      return [];
    }

    throw new Error(String(error), { cause: error });
  }
}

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

export async function movePath(originPath: string, destinationPath: string): Promise<void> {
  await ensureParentDirectory(destinationPath);
  await removePath(destinationPath);

  try {
    await rename(originPath, destinationPath);
    return;
  } catch {
    // A rename fails across devices, so copy and delete the source instead.
  }

  try {
    await cp(originPath, destinationPath, { recursive: true });
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }

  await removePath(originPath);
}

export async function readStatPath(path: string): Promise<Stats> {
  try {
    return await stat(path);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export async function readFileHead(path: string, maxBytes: number): Promise<string> {
  const fileHandle = await open(path, 'r');

  try {
    const headBuffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await fileHandle.read(headBuffer, 0, maxBytes, 0);

    return headBuffer.toString('utf8', 0, bytesRead);
  } finally {
    await fileHandle.close();
  }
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

      if (dirent.isDirectory() && (await hasSymbolicLink(join(path, dirent.name)))) {
        return true;
      }
    }

    return false;
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export function isPathInsideOrSame(path: string, parentPath: string): boolean {
  const relativePath = relative(resolve(parentPath), resolve(path));

  if (relativePath == '..' || relativePath.startsWith(`..${sep}`)) {
    return false;
  }

  return !isAbsolute(relativePath);
}

export function readFileSystemErrorCode(error: unknown): string | null {
  if (typeof error != 'object' || error == null || !('code' in error)) {
    return null;
  }

  return String(error.code);
}

export function pickErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }

  if (error.cause instanceof Error) {
    return `${error.message} (${error.cause.message})`;
  }

  return error.message;
}
