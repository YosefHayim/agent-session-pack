import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionOriginKind } from '../providers/types.js';

export async function measureOriginBytes(
  path: string,
  originKind?: SessionOriginKind,
): Promise<number> {
  const kind = await findOriginKind(path, originKind);

  if (kind == 'file') {
    const fileStat = await stat(path);
    return fileStat.size;
  }

  return sumFileBytes(path);
}

export async function findOriginKind(
  path: string,
  originKind: SessionOriginKind | undefined,
): Promise<SessionOriginKind> {
  if (originKind != null) {
    return originKind;
  }

  const pathStat = await stat(path);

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
