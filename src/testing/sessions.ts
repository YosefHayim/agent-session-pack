import { constants } from 'node:fs';
import { copyFile, mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProviderAdapter } from '../providers/types.js';
import type { CompressionAdapter } from '../vault/compression.js';

export const copyCompression: CompressionAdapter = {
  compress: function copyOriginToArchive(request) {
    // The flag refuses to replace an archive that is already in the vault.
    return copyFile(request.uncompressedPath, request.archivePath, constants.COPYFILE_EXCL);
  },
  decompress: function copyArchiveToRestored(request) {
    return copyFile(request.archivePath, request.restoredPath);
  },
};

interface ArchiveProviderRequest {
  readonly id: ProviderAdapter['id'];
  readonly mode: ProviderAdapter['mode'];
  readonly rootRelative: string;
  readonly discover: ProviderAdapter['discover'];
}

export function createArchiveProvider(request: ArchiveProviderRequest): ProviderAdapter {
  return {
    id: request.id,
    label: request.id,
    mode: request.mode,
    defaultRoots: function listDefaultRoots(home) {
      return [join(home, request.rootRelative)];
    },
    discover: request.discover,
  };
}

interface ColdSession {
  readonly home: string;
  readonly relativeDir: string;
  readonly fileName: string;
  readonly sessionJsonl: string;
  readonly modifiedAt: Date;
}

export async function writeColdSession(session: ColdSession) {
  const sessionFolder = join(session.home, session.relativeDir);
  const sessionPath = join(sessionFolder, session.fileName);

  try {
    await mkdir(sessionFolder, { recursive: true });
    await writeFile(sessionPath, session.sessionJsonl);
    await utimes(sessionPath, session.modifiedAt, session.modifiedAt);
  } catch (error) {
    throw new Error(`Could not write cold session ${sessionPath}`, { cause: error });
  }

  return { path: sessionPath, sessionJsonl: session.sessionJsonl };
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
