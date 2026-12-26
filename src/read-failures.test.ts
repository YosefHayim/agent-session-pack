import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWrappersBinPath, uninstallLifecycleWrappers } from './lifecycle/wrappers.js';
import { packProviderSessions } from './pack/pack-all-providers.js';
import { codexProvider } from './providers/codex.js';
import { runRestoreCommand } from './restore/commands.js';
import { runListCommand } from './scan/list-command.js';
import { scanStores } from './scan/stores.js';
import { createSettingsPath, findVaultPath } from './setup/settings.js';
import { validateVaultPath } from './setup/vault-path.js';
import { copyCompression, createArchiveProvider, writeColdSession } from './testing/sessions.js';
import type { CompressionAdapter } from './vault/compression.js';
import { createDefaultVaultPath } from './vault/paths.js';

const coldModifiedAt = new Date('2026-06-01T12:00:00.000Z');
const sessionJsonl = '{"type":"user","text":"late fee"}\n';

async function packColdSession(home: string, compression: CompressionAdapter) {
  const coldSession = await writeColdSession({
    home,
    relativeDir: join('.codex', 'sessions'),
    fileName: 'late-fee.jsonl',
    sessionJsonl,
    modifiedAt: coldModifiedAt,
  });
  const provider = createArchiveProvider({
    id: 'codex',
    mode: 'archive',
    rootRelative: join('.codex', 'sessions'),
    discover() {
      return Promise.resolve([
        {
          id: 'late-fee',
          provider: 'codex',
          title: 'late fee',
          slug: 'late-fee',
          originalPath: coldSession.path,
          modifiedAt: coldModifiedAt,
          sizeBytes: Buffer.byteLength(sessionJsonl),
          sourceKind: 'file',
        },
      ]);
    },
  });
  const report = await packProviderSessions({
    home,
    vaultPath: createDefaultVaultPath(home),
    providers: [provider],
    olderThan: '7d',
    olderThanMs: 7 * 24 * 60 * 60 * 1000,
    now: new Date('2026-07-06T12:00:00.000Z'),
    apply: true,
    compression,
  });

  return { originalPath: coldSession.path, packRow: report.rows[0] };
}

// A path below a file fails with ENOTDIR, a real failure that is not "file not there".
describe('a read that fails is reported, never taken for a missing file', () => {
  let home: string;
  let printedText: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'agent-session-pack-read-failures-'));
    printedText = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      printedText += String(chunk);
      return true;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(home, { recursive: true, force: true });
  });

  it('stops instead of using the default vault when the settings cannot be read', async () => {
    await mkdir(createSettingsPath(home), { recursive: true });

    await expect(findVaultPath(home)).rejects.toThrow('EISDIR');
  });

  it('stops instead of reporting no sessions when a session folder cannot be read', async () => {
    const filePath = join(home, 'file');
    await writeFile(filePath, '');
    const stores = [{ provider: codexProvider.id, path: join(filePath, 'sessions') }];

    await expect(scanStores({ providers: [codexProvider], stores })).rejects.toThrow('ENOTDIR');
  });

  it('stops instead of listing an empty vault when its records cannot be read', async () => {
    const vaultPath = createDefaultVaultPath(home);
    await mkdir(vaultPath, { recursive: true });
    await writeFile(join(vaultPath, 'manifests'), '');

    await expect(runListCommand({ home, json: true })).rejects.toThrow('ENOTDIR');
    expect(printedText).toBe('');
  });

  it('names the read problem when a chosen vault folder cannot be checked', async () => {
    const filePath = join(home, 'file');
    await writeFile(filePath, '');

    const validation = validateVaultPath({
      home,
      inputPath: join(filePath, 'vault'),
      providerRoots: [],
    });

    await expect(validation).rejects.toThrow('ENOTDIR');
  });

  it('stops when the wrappers folder cannot be read, but not when it is missing', async () => {
    const vaultPath = createDefaultVaultPath(home);
    await expect(uninstallLifecycleWrappers(vaultPath)).resolves.toBeUndefined();

    await mkdir(vaultPath, { recursive: true });
    await writeFile(createWrappersBinPath(vaultPath), '');

    await expect(uninstallLifecycleWrappers(vaultPath)).rejects.toThrow('ENOTDIR');
  });

  it('keeps the session and says why once when a file goes missing while packing', async () => {
    const compressionWithoutRestoredCopy: CompressionAdapter = {
      compress: copyCompression.compress,
      decompress() {
        return Promise.resolve();
      },
    };

    const { originalPath, packRow } = await packColdSession(home, compressionWithoutRestoredCopy);
    const skipReason = packRow?.skippedSessions[0]?.reason ?? '';

    expect(packRow).toMatchObject({ packedSessions: 0 });
    expect(skipReason.startsWith('could not pack: ENOENT: no such file or directory')).toBe(true);
    expect(skipReason.split('ENOENT')).toHaveLength(2);
    await expect(readFile(originalPath, 'utf8')).resolves.toBe(sessionJsonl);
  });

  it('fails the restore and keeps the record when the archive is gone', async () => {
    const vaultPath = createDefaultVaultPath(home);
    const { originalPath } = await packColdSession(home, copyCompression);
    await rm(originalPath);
    const archivesFolder = join(vaultPath, 'archives', 'codex');
    const [archiveName] = await readdir(archivesFolder);
    await rm(join(archivesFolder, archiveName ?? ''));

    const restore = runRestoreCommand({
      home,
      selector: 'codex:late-fee',
      provider: undefined,
      to: undefined,
      json: true,
      compression: copyCompression,
    });

    await expect(restore).rejects.toThrow('ENOENT');
    expect(printedText).toBe('');
    await expect(readdir(join(vaultPath, 'manifests', 'codex'))).resolves.toHaveLength(1);
    await expect(readdir(dirname(originalPath))).resolves.toEqual([]);
  });

  it('keeps the placeholder of a session when its archive is gone', async function keepsPlaceholder() {
    const { originalPath } = await packColdSession(home, copyCompression);
    const placeholder = await readFile(originalPath, 'utf8');
    await rm(join(createDefaultVaultPath(home), 'archives'), { recursive: true });

    const restore = runRestoreCommand({
      home,
      selector: 'codex:late-fee',
      provider: undefined,
      to: undefined,
      json: true,
      compression: copyCompression,
    });

    await expect(restore).rejects.toThrow('ENOENT');
    await expect(readFile(originalPath, 'utf8')).resolves.toBe(placeholder);
    await expect(readdir(dirname(originalPath))).resolves.toHaveLength(1);
  });
});

describe('JSON output', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is indented by two spaces and ends with one new line', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agent-session-pack-json-output-'));
    const vaultPath = createDefaultVaultPath(home);
    let printedText = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      printedText += String(chunk);
      return true;
    });

    await runListCommand({ home, json: true });
    await rm(home, { recursive: true, force: true });

    expect(printedText).toBe(
      `{\n  "command": "list",\n  "vaultPath": "${vaultPath}",\n  "sessions": []\n}\n`,
    );
  });
});
