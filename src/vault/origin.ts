import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionOriginKind } from '../providers/types.js';
import { readStatPath } from '../shared/file-system.js';

export async function measureOriginBytes(
  path: string,
  originKind?: SessionOriginKind,
): Promise<number> {
  const kind = await findOriginKind(path, originKind);

  if (kind == 'file') {
    const fileStat = await readStatPath(path);
    return fileStat.size;
  }

  try {
    return await sumFileBytes(path);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export async function findOriginKind(
  path: string,
  originKind: SessionOriginKind | undefined,
): Promise<SessionOriginKind> {
  if (originKind != null) {
    return originKind;
  }

  const pathStat = await readStatPath(path);

  if (pathStat.isDirectory()) {
    return 'directory';
  }

  return 'file';
}

async function sumFileBytes(directory: string): Promise<number> {
  const dirents = await readdir(directory, { withFileTypes: true });
  let sizeBytes = 0;

  for (const dirent of dirents) {
    const childPath = join(directory, dirent.name);

    if (dirent.isDirectory()) {
      sizeBytes += await sumFileBytes(childPath);
    } else if (dirent.isFile()) {
      const fileStat = await stat(childPath);
      sizeBytes += fileStat.size;
    }
  }

  return sizeBytes;
}
