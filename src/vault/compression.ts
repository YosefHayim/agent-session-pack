import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// A stuck zstd or tar must not hold the vault lock forever.
export const ARCHIVE_TOOL_TIMEOUT_MS = 30 * 60 * 1000;

const ZSTD_QUIET_FLAG = '-q';
const ZSTD_FORCE_FLAG = '-f';
const ZSTD_TARGET_FILE_FLAG = '-o';
// Every argument after this one is a path, even one that starts with a dash.
const END_OF_FLAGS = '--';

const execFileAsync = promisify(execFile);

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

export function createZstdCompression(): CompressionAdapter {
  async function compress(request: CompressionRequest): Promise<void> {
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

  async function decompress(request: DecompressionRequest): Promise<void> {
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

async function runZstd(argumentList: string[]): Promise<void> {
  try {
    await execFileAsync('zstd', argumentList, { timeout: ARCHIVE_TOOL_TIMEOUT_MS });
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}
