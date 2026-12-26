import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packProviderSessions } from './pack/pack-all-providers.js';
import type { DiscoveredSession } from './providers/types.js';
import { restoreManifest } from './restore/restore-from-manifest.js';
import {
  copyCompression,
  createArchiveProvider,
  writeColdSession,
  writeSessionDirectory,
} from './testing/sessions.js';
import type { CompressionAdapter } from './vault/compression.js';
import { listVaultSessionManifests, type SessionManifest } from './vault/manifest.js';

const packedAt = new Date('2026-07-06T12:00:00.000Z');
const coldModifiedAt = new Date('2026-06-01T12:00:00.000Z');
const firstMessage = '{"type":"user","text":"first message"}\n';
const newMessage = '{"type":"user","text":"written after the restore"}\n';

interface Workspace {
  readonly home: string;
  readonly vaultPath: string;
  readonly session: DiscoveredSession;
}

async function createWorkspaceWithSession(): Promise<Workspace> {
  const home = await mkdtemp(join(tmpdir(), 'agent-session-pack-again-'));
  const coldSession = await writeColdSession({
    home,
    relativeDir: join('.codex', 'sessions'),
    fileName: 'late-fee.jsonl',
    sessionJsonl: firstMessage,
    modifiedAt: coldModifiedAt,
  });

  return {
    home,
    vaultPath: join(home, 'vault'),
    session: createDiscoveredSession(coldSession.path, 'file'),
  };
}

async function createWorkspaceWithFolderSession(): Promise<Workspace> {
  const home = await mkdtemp(join(tmpdir(), 'agent-session-pack-again-'));
  const sessionsRoot = join(home, '.codex', 'sessions');
  await mkdir(sessionsRoot, { recursive: true });
  const sessionFolder = await writeSessionDirectory(sessionsRoot);

  return {
    home,
    vaultPath: join(home, 'vault'),
    session: createDiscoveredSession(sessionFolder, 'directory'),
  };
}

function createDiscoveredSession(
  originalPath: string,
  sourceKind: 'directory' | 'file',
): DiscoveredSession {
  return {
    id: 'late-fee',
    provider: 'codex',
    title: 'late fee',
    slug: 'late-fee',
    originalPath,
    modifiedAt: coldModifiedAt,
    sizeBytes: 64,
    sourceKind,
  };
}

async function packSession(workspace: Workspace, compression = copyCompression) {
  const report = await packProviderSessions({
    home: workspace.home,
    vaultPath: workspace.vaultPath,
    providers: [
      createArchiveProvider({
        id: 'codex',
        mode: 'archive',
        rootRelative: join('.codex', 'sessions'),
        discover() {
          return Promise.resolve([workspace.session]);
        },
      }),
    ],
    olderThan: '7d',
    olderThanMs: 7 * 24 * 60 * 60 * 1000,
    now: packedAt,
    apply: true,
    compression,
  });

  return report.rows[0];
}

async function readOnlyManifest(workspace: Workspace): Promise<SessionManifest> {
  const manifests = await listVaultSessionManifests(workspace.vaultPath);
  const [manifest] = manifests;

  if (manifest == null || manifests.length > 1) {
    throw new Error(`Expected one manifest, found ${manifests.length}.`);
  }

  return manifest;
}

async function restoreSession(workspace: Workspace) {
  return restoreManifest({
    compression: copyCompression,
    home: workspace.home,
    manifest: await readOnlyManifest(workspace),
    vaultPath: workspace.vaultPath,
  });
}

function listArchives(workspace: Workspace): Promise<string[]> {
  return readdir(join(workspace.vaultPath, 'archives', 'codex'));
}

describe('packing a restored session again', () => {
  it('packs an unchanged session again and keeps only the new archive', async () => {
    const workspace = await createWorkspaceWithSession();

    await packSession(workspace);
    await restoreSession(workspace);
    const secondPack = await packSession(workspace);

    expect(secondPack).toMatchObject({ packedSessions: 1, skippedSessions: [] });
    await expect(readFile(workspace.session.originalPath, 'utf8')).resolves.toContain(
      'agent-session-pack-archived-stub',
    );
    await expect(listArchives(workspace)).resolves.toHaveLength(1);

    await restoreSession(workspace);
    await expect(readFile(workspace.session.originalPath, 'utf8')).resolves.toBe(firstMessage);
  });

  it('packs the new messages of a restored session, time after time', async () => {
    const workspace = await createWorkspaceWithSession();
    let expectedMessages = firstMessage;

    await packSession(workspace);

    for (const message of [newMessage, '{"type":"user","text":"even later"}\n']) {
      await restoreSession(workspace);
      await appendFile(workspace.session.originalPath, message);
      expectedMessages += message;
      const nextPack = await packSession(workspace);

      expect(nextPack).toMatchObject({ packedSessions: 1, skippedSessions: [] });
      await expect(listArchives(workspace)).resolves.toHaveLength(1);
    }

    await restoreSession(workspace);
    await expect(readFile(workspace.session.originalPath, 'utf8')).resolves.toBe(expectedMessages);
  });

  it('packs a restored folder session whose files were rewritten', async () => {
    const workspace = await createWorkspaceWithFolderSession();
    const summaryPath = join(workspace.session.originalPath, 'summary.json');

    await packSession(workspace);
    await restoreSession(workspace);
    await writeFile(summaryPath, '{"title":"renamed"}\n');
    const secondPack = await packSession(workspace);

    expect(secondPack).toMatchObject({ packedSessions: 1, skippedSessions: [] });
    await expect(listArchives(workspace)).resolves.toHaveLength(1);

    await restoreSession(workspace);
    await expect(readFile(summaryPath, 'utf8')).resolves.toBe('{"title":"renamed"}\n');
  });

  it('packs a session with new messages that an older version restored', async () => {
    const workspace = await createWorkspaceWithSession();

    await packSession(workspace);
    // Older versions put the session back without writing down that they did.
    await writeFile(workspace.session.originalPath, firstMessage + newMessage);
    const secondPack = await packSession(workspace);

    expect(secondPack).toMatchObject({ packedSessions: 1, skippedSessions: [] });
  });
});

describe('packing again never loses the only copy of a session', () => {
  it('keeps the old archive when an agent wrote a different session over the stub', async () => {
    const workspace = await createWorkspaceWithSession();

    await packSession(workspace);
    await writeFile(workspace.session.originalPath, newMessage);
    const secondPack = await packSession(workspace);

    expect(secondPack).toMatchObject({
      packedSessions: 0,
      skippedSessions: [
        { reason: 'its archive may hold messages that this session does not have' },
      ],
    });
    const manifest = await readOnlyManifest(workspace);
    await expect(readFile(manifest.archivePath, 'utf8')).resolves.toBe(firstMessage);
    await expect(readFile(workspace.session.originalPath, 'utf8')).resolves.toBe(newMessage);
  });

  it('keeps the old archive when a restored session lost its first messages', async () => {
    const workspace = await createWorkspaceWithSession();

    await packSession(workspace);
    await restoreSession(workspace);
    await writeFile(workspace.session.originalPath, newMessage);
    const secondPack = await packSession(workspace);

    expect(secondPack).toMatchObject({ packedSessions: 0 });
    const manifest = await readOnlyManifest(workspace);
    await expect(readFile(manifest.archivePath, 'utf8')).resolves.toBe(firstMessage);
  });

  it('never deletes an archive of another session that a damaged record names', async () => {
    const workspace = await createWorkspaceWithSession();
    const manifestsFolder = join(workspace.vaultPath, 'manifests', 'codex');
    const otherArchivePath = join(workspace.vaultPath, 'archives', 'codex', 'other.jsonl.zst');

    await packSession(workspace);
    await restoreSession(workspace);
    await writeFile(otherArchivePath, 'another session');
    const manifest = await readOnlyManifest(workspace);
    const [manifestName] = await readdir(manifestsFolder);
    await writeFile(
      join(manifestsFolder, manifestName ?? ''),
      JSON.stringify({ ...manifest, archivePath: otherArchivePath }),
    );
    const secondPack = await packSession(workspace);

    expect(secondPack).toMatchObject({ packedSessions: 1 });
    await expect(readFile(otherArchivePath, 'utf8')).resolves.toBe('another session');
  });

  it('puts the session back and keeps the old archive when the new record cannot be saved', async () => {
    const workspace = await createWorkspaceWithSession();
    const manifestsFolder = join(workspace.vaultPath, 'manifests', 'codex');

    await packSession(workspace);
    await restoreSession(workspace);
    const [manifestName] = await readdir(manifestsFolder);
    // A leftover file with this name makes the next save fail.
    await writeFile(join(manifestsFolder, `${manifestName}.${process.pid}.staging`), '');
    const failedPack = await packSession(workspace);

    expect(failedPack).toMatchObject({ packedSessions: 0 });
    await expect(readFile(workspace.session.originalPath, 'utf8')).resolves.toBe(firstMessage);
    const manifest = await readOnlyManifest(workspace);
    await expect(readFile(manifest.archivePath, 'utf8')).resolves.toBe(firstMessage);
    await expect(listArchives(workspace)).resolves.toHaveLength(1);
  });

  it('keeps the session and the old archive when packing again fails', async () => {
    const workspace = await createWorkspaceWithSession();
    const brokenCompression: CompressionAdapter = {
      compress: copyCompression.compress,
      decompress(paths) {
        return writeFile(paths.restoredPath, 'damaged');
      },
    };

    await packSession(workspace);
    await restoreSession(workspace);
    const failedPack = await packSession(workspace, brokenCompression);

    expect(failedPack).toMatchObject({ packedSessions: 0 });
    await expect(readFile(workspace.session.originalPath, 'utf8')).resolves.toBe(firstMessage);
    const manifest = await readOnlyManifest(workspace);
    await expect(readFile(manifest.archivePath, 'utf8')).resolves.toBe(firstMessage);
    await expect(listArchives(workspace)).resolves.toHaveLength(1);
  });

  it('packs again when the old archive is gone', async () => {
    const workspace = await createWorkspaceWithSession();

    await packSession(workspace);
    await restoreSession(workspace);
    const firstManifest = await readOnlyManifest(workspace);
    await rm(firstManifest.archivePath);
    const secondPack = await packSession(workspace);

    expect(secondPack).toMatchObject({ packedSessions: 1, skippedSessions: [] });
    await restoreSession(workspace);
    await expect(readFile(workspace.session.originalPath, 'utf8')).resolves.toBe(firstMessage);
  });

  it('restores the newest archive even when the list of sessions was read before', async () => {
    const workspace = await createWorkspaceWithSession();

    await packSession(workspace);
    const olderManifest = await readOnlyManifest(workspace);
    await restoreSession(workspace);
    await appendFile(workspace.session.originalPath, newMessage);
    await packSession(workspace);

    const manifestRestore = await restoreManifest({
      compression: copyCompression,
      home: workspace.home,
      manifest: olderManifest,
      vaultPath: workspace.vaultPath,
    });

    expect(manifestRestore.status).toBe('restored');
    await expect(readFile(workspace.session.originalPath, 'utf8')).resolves.toBe(
      firstMessage + newMessage,
    );
  });
});
