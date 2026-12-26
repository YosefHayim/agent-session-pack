import { chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readFileSystemErrorCode } from '../shared/file-system.js';
import { createWrapperScript } from './wrapper-script.js';

const WRAPPER_PROVIDERS = ['codex', 'claude', 'grok', 'gemini', 'kimi', 'opencode', 'kiro'];

interface InstallLifecycleWrappersRequest {
  readonly vaultPath: string;
  readonly cliEntrypoint: string;
}

export function createWrappersBinPath(vaultPath: string): string {
  return join(vaultPath, 'bin');
}

export async function installLifecycleWrappers(
  request: InstallLifecycleWrappersRequest,
): Promise<string> {
  const binPath = createWrappersBinPath(request.vaultPath);

  try {
    await mkdir(binPath, { recursive: true });

    for (const provider of WRAPPER_PROVIDERS) {
      const wrapperPath = join(binPath, provider);
      const script = createWrapperScript({
        provider,
        cliEntrypoint: request.cliEntrypoint,
        binPath,
        nodePath: process.execPath,
      });

      await writeFile(wrapperPath, script, { encoding: 'utf8' });
      await chmod(wrapperPath, 0o755);
    }

    return binPath;
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export async function uninstallLifecycleWrappers(vaultPath: string): Promise<void> {
  const binPath = createWrappersBinPath(vaultPath);

  try {
    const fileNames = await listBinFileNames(binPath);

    for (const fileName of fileNames) {
      // Only our own wrappers are removed; anything else in the folder stays.
      if (WRAPPER_PROVIDERS.includes(fileName)) {
        await rm(join(binPath, fileName), { force: true });
      }
    }
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

async function listBinFileNames(binPath: string): Promise<string[]> {
  try {
    return await readdir(binPath);
  } catch (error) {
    if (readFileSystemErrorCode(error) == 'ENOENT') {
      return [];
    }

    throw error;
  }
}
