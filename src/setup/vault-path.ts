import { constants, type Stats } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isPathInsideOrSame, readFileSystemErrorCode } from '../shared/file-system.js';

export function expandHomePath(path: string, home: string): string {
  if (path == '~') {
    return home;
  }

  if (path.startsWith('~/')) {
    return join(home, path.slice('~/'.length));
  }

  return resolve(path);
}

interface VaultPathToValidate {
  readonly home: string;
  readonly inputPath: string;
  readonly providerRoots: ReadonlyArray<string>;
}

export async function validateVaultPath(request: VaultPathToValidate) {
  const trimmedPath = request.inputPath.trim();

  if (trimmedPath.length == 0) {
    throw new Error('Vault path cannot be empty.');
  }

  const path = expandHomePath(trimmedPath, request.home);
  const providerRoots = request.providerRoots.map(function expandProviderRoot(providerRoot) {
    return expandHomePath(providerRoot, request.home);
  });
  const isInsideProviderStore = providerRoots.some(function containsVaultPath(providerRoot) {
    return isPathInsideOrSame(path, providerRoot);
  });

  if (isInsideProviderStore) {
    throw new Error('Vault path cannot be inside a provider session store.');
  }

  const vaultStat = await readStatIfPresent(path);

  if (vaultStat == null) {
    await assertWritableParent(path);
    return { path };
  }

  if (!vaultStat.isDirectory()) {
    throw new Error('Vault path exists but is not a directory.');
  }

  await assertWritable(path);
  return { path };
}

async function assertWritableParent(path: string): Promise<void> {
  const parentPath = dirname(path);
  const parentStat = await readStatIfPresent(parentPath);

  if (parentStat == null) {
    throw new Error('Vault parent directory does not exist.');
  }

  if (!parentStat.isDirectory()) {
    throw new Error('Vault parent path exists but is not a directory.');
  }

  await assertWritable(parentPath);
}

async function readStatIfPresent(path: string): Promise<Stats | null> {
  try {
    return await stat(path);
  } catch (error) {
    if (readFileSystemErrorCode(error) == 'ENOENT') {
      return null;
    }

    throw new Error(String(error), { cause: error });
  }
}

async function assertWritable(path: string): Promise<void> {
  try {
    await access(path, constants.W_OK);
  } catch {
    throw new Error('Vault path is not writable.');
  }
}
