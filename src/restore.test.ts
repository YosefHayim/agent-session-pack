import { createHash } from 'node:crypto';
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccessLogPath } from './lifecycle/access-log.js';
import { runPackCommand } from './pack/command.js';
import { packProviderSessions } from './pack/pack-all-providers.js';
import type { DiscoveredSession, ProviderAdapter } from './providers/types.js';
import { runEnsureRestoredCommand, runOpenCommand, runRestoreCommand } from './restore/commands.js';
import { ensureSessionRestored } from './restore/find-and-restore.js';
import { restoreManifest } from './restore/restore-from-manifest.js';
import { findPackedSession, type SessionSelectorRequest } from './restore/selector.js';
import { unpackProviderSessions } from './restore/unpack.js';
import { runUnpackCommand } from './restore/unpack-command.js';
import { writeSetupSettings } from './setup/settings.js';
import {
  copyCompression,
  createArchiveProvider,
  writeColdSession,
  writeSessionDirectory,
} from './testing/sessions.js';
import {
  listSessionManifestPaths,
  listVaultSessionManifests,
  readSessionManifest,
  type SessionManifest,
  writeSessionManifest,
} from './vault/manifest.js';
import { findArchivedStubCondition, writeArchivedStub } from './vault/stub.js';

type SelectorQuery = Omit<SessionSelectorRequest, 'manifests'>;

function readManifest(
  fields: Pick<SessionManifest, 'sessionId' | 'provider' | 'title' | 'slug'>,
): SessionManifest {
  return {
    ...fields,
    originalPath: `/sessions/${fields.sessionId}.jsonl`,
    archivePath: `/vault/${fields.sessionId}.jsonl.zst`,
    sourceSha256: 'sha',
    sourceBytes: 1,
    archivedAt: '2026-07-01T00:00:00.000Z',
    sourceKind: 'file',
  };
}

const sessionManifests: ReadonlyArray<SessionManifest> = [
  readManifest({
    sessionId: '019a2f10-oly',
    provider: 'codex',
    title: 'Oly App migration',
    slug: 'oly-app-migration',
  }),
  readManifest({
    sessionId: 'c7e4-notes',
    provider: 'claude',
    title: 'Oly App migration notes',
    slug: 'oly-app-migration-notes',
  }),
  readManifest({
    sessionId: 'kiro-1',
    provider: 'kiro',
    title: 'Kiro climb game blueprint',
    slug: 'kiro-climb-game-blueprint',
  }),
  readManifest({ sessionId: 'abc', provider: 'codex', title: 'Short id', slug: 'short-id' }),
  readManifest({ sessionId: 'abcdef', provider: 'codex', title: 'Long id', slug: 'long-id' }),
];

function readSelection(query: SelectorQuery) {
  return findPackedSession({ ...query, manifests: sessionManifests });
}

describe('session selector', () => {
  it('resolves a provider-prefixed slug', () => {
    const selection = readSelection({
      selector: 'codex:oly-app-migration',
      provider: undefined,
      match: 'fuzzy',
    });

    expect(selection).toMatchObject({ status: 'found', manifest: { sessionId: '019a2f10-oly' } });
  });

  it('resolves an exact session name in any case', () => {
    const selection = readSelection({
      selector: 'kiro CLIMB game blueprint',
      provider: undefined,
      match: 'exact',
    });

    expect(selection).toMatchObject({ status: 'found', manifest: { sessionId: 'kiro-1' } });
  });

  it('resolves a unique session id prefix', () => {
    const selection = readSelection({ selector: '019a', provider: undefined, match: 'fuzzy' });

    expect(selection).toMatchObject({ status: 'found', manifest: { sessionId: '019a2f10-oly' } });
  });

  it('prefers an exact id over longer ids that share it', () => {
    const selection = readSelection({ selector: 'abc', provider: undefined, match: 'fuzzy' });

    expect(selection).toMatchObject({ status: 'found', manifest: { sessionId: 'abc' } });
  });

  it('resolves words found in the session name', () => {
    const selection = readSelection({
      selector: 'climb blueprint',
      provider: undefined,
      match: 'fuzzy',
    });

    expect(selection).toMatchObject({ status: 'found', manifest: { sessionId: 'kiro-1' } });
  });

  it('narrows fuzzy words to the provider flag', () => {
    const selection = readSelection({
      selector: 'oly migration',
      provider: 'claude',
      match: 'fuzzy',
    });

    expect(selection).toMatchObject({ status: 'found', manifest: { sessionId: 'c7e4-notes' } });
  });

  it('returns every candidate when a selector is ambiguous', () => {
    const selection = readSelection({
      selector: 'oly migration',
      provider: undefined,
      match: 'fuzzy',
    });

    expect(selection).toMatchObject({
      status: 'ambiguous',
      candidates: [
        expect.objectContaining({ sessionId: '019a2f10-oly' }),
        expect.objectContaining({ sessionId: 'c7e4-notes' }),
      ],
    });
  });

  it('ignores id prefixes and words in exact mode', () => {
    const idPrefixSelection = readSelection({
      selector: 'abcd',
      provider: undefined,
      match: 'exact',
    });
    const wordSelection = readSelection({
      selector: 'climb blueprint',
      provider: undefined,
      match: 'exact',
    });

    expect(idPrefixSelection).toEqual({ status: 'not-found' });
    expect(wordSelection).toEqual({ status: 'not-found' });
  });

  it('matches nothing for a selector without words', () => {
    const selection = readSelection({
      selector: 'codex: ?? ',
      provider: undefined,
      match: 'fuzzy',
    });

    expect(selection).toEqual({ status: 'not-found' });
  });
});

function createWorkspace(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'agent-session-pack-ensure-restored-'));
}

describe('ensureSessionRestored', () => {
  it('ensures one archived session is restored with lifecycle enabled and refuses conflicts', async () => {
    const home = await createWorkspace();
    const vaultPath = join(home, '.agent-session-pack-test');
    const now = new Date('2026-07-06T12:00:00.000Z');
    const coldModifiedAt = new Date('2026-06-01T12:00:00.000Z');
    const sessionJsonl = '{"type":"user","text":"ensure restored"}\n';
    const session = await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
      fileName: 'ensure-session.jsonl',
      sessionJsonl,
      modifiedAt: coldModifiedAt,
    });

    const discovered: DiscoveredSession = {
      id: 'ensure-session',
      provider: 'codex',
      title: 'ensure restored',
      slug: 'ensure-restored',
      originalPath: session.path,
      modifiedAt: coldModifiedAt,
      sizeBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      sourceKind: 'file',
    };

    const providers: ReadonlyArray<ProviderAdapter> = [
      createArchiveProvider({
        id: 'codex',
        mode: 'archive',
        rootRelative: join('.codex', 'sessions'),
        discover: () => Promise.resolve([discovered]),
      }),
    ];

    await packProviderSessions({
      home,
      vaultPath,
      providers,
      olderThan: '7d',
      olderThanMs: 7 * 24 * 60 * 60 * 1000,
      now,
      apply: true,
      compression: copyCompression,
    });
    const stubAfterPack = JSON.parse(await readFile(session.path, 'utf8')) as {
      agentSessionPack: string;
    };
    expect(stubAfterPack.agentSessionPack).toBe('agent-session-pack-archived-stub');

    const disabled = await ensureSessionRestored({
      command: 'ensure-restored',
      home,
      vaultPath,
      selector: 'ensure-session',
      selectorMatch: 'exact',
      provider: 'codex',
      compression: copyCompression,
      restoreOnLaunchEnabled: false,
      requireLifecycleEnabled: true,
    });
    expect(disabled.status).toBe('lifecycle-disabled');
    await expect(readFile(session.path, 'utf8')).resolves.toContain(
      'agent-session-pack-archived-stub',
    );

    const restored = await ensureSessionRestored({
      command: 'ensure-restored',
      home,
      vaultPath,
      selector: 'codex:ensure-session',
      selectorMatch: 'exact',
      provider: undefined,
      compression: copyCompression,
      restoreOnLaunchEnabled: true,
      requireLifecycleEnabled: true,
    });
    expect(restored).toMatchObject({
      status: 'restored',
      provider: 'codex',
      sessionId: 'ensure-session',
      originalPath: session.path,
    });
    await expect(readFile(session.path, 'utf8')).resolves.toBe(sessionJsonl);

    const alreadyPresent = await ensureSessionRestored({
      command: 'restore',
      home,
      vaultPath,
      selector: 'ensure-session',
      selectorMatch: 'exact',
      provider: 'codex',
      compression: copyCompression,
      restoreOnLaunchEnabled: true,
      requireLifecycleEnabled: false,
    });
    expect(alreadyPresent.status).toBe('already-present');

    await writeFile(session.path, '{"type":"user","text":"changed live"}\n');
    const conflict = await ensureSessionRestored({
      command: 'restore',
      home,
      vaultPath,
      selector: 'ensure-session',
      selectorMatch: 'exact',
      provider: 'codex',
      compression: copyCompression,
      restoreOnLaunchEnabled: true,
      requireLifecycleEnabled: false,
    });
    expect(conflict.status).toBe('conflict');
    await expect(readFile(session.path, 'utf8')).resolves.toBe(
      '{"type":"user","text":"changed live"}\n',
    );
  });
});

function createWorkspaceUnpackSessions(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'agent-session-pack-unpack-sessions-'));
}

describe('unpackProviderSessions', () => {
  it('reports unpack dry-run and no-archives rows without restoring originals', async () => {
    const home = await createWorkspaceUnpackSessions();
    const vaultPath = join(home, '.agent-session-pack-test');
    const originalPath = join(home, '.codex', 'sessions', 'cold.jsonl');
    const archivePath = join(vaultPath, 'archives', 'codex', 'cold.jsonl.zst');
    const manifestPath = join(vaultPath, 'manifests', 'codex', 'cold.json');
    const sessionJsonl = '{"type":"user","text":"archived"}\n';

    await mkdir(join(vaultPath, 'archives', 'codex'), { recursive: true });
    await writeFile(archivePath, sessionJsonl);
    await writeSessionManifest(manifestPath, {
      sessionId: 'cold',
      provider: 'codex',
      title: 'archived',
      slug: 'archived',
      originalPath,
      archivePath,
      sourceSha256: 'deadbeef',
      sourceBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      archiveBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      archivedAt: '2026-07-01T00:00:00.000Z',
      sourceKind: 'file',
    });

    const providers: ReadonlyArray<ProviderAdapter> = [
      createArchiveProvider({
        id: 'codex',
        mode: 'archive',
        rootRelative: join('.codex', 'sessions'),
        discover: () => Promise.resolve([]),
      }),
      createArchiveProvider({
        id: 'claude',
        mode: 'archive',
        rootRelative: join('.claude', 'projects'),
        discover: () => Promise.resolve([]),
      }),
    ];

    const report = await unpackProviderSessions({
      home,
      vaultPath,
      providers,
      apply: false,
      compression: copyCompression,
    });

    expect(report.command).toBe('unpack');
    expect(report.apply).toBe(false);
    expect(report.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          provider: 'codex',
          status: 'dry-run',
          archivedSessions: 1,
          restoredSessions: 0,
          beforeBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
          archiveBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
          touchedOriginals: false,
          reason: '--apply required to restore originals',
        }),
        expect.objectContaining({
          provider: 'claude',
          status: 'no-archives',
          archivedSessions: 0,
          reason: 'no manifests found in vault',
        }),
      ]),
    );

    await expect(stat(originalPath)).rejects.toMatchObject({ code: 'ENOENT' });
    const manifests = await listSessionManifestPaths(join(vaultPath, 'manifests'));
    expect(manifests).toEqual([manifestPath]);
    const manifest = await readSessionManifest(manifestPath);
    expect(manifest.sessionId).toBe('cold');
  });

  it('packs a cold file session on apply and unpacks it back with byte-exact content', async () => {
    const home = await createWorkspaceUnpackSessions();
    const vaultPath = join(home, '.agent-session-pack-test');
    const now = new Date('2026-07-06T12:00:00.000Z');
    const coldModifiedAt = new Date('2026-06-01T12:00:00.000Z');
    const sessionJsonl = '{"type":"user","text":"apply pack unpack"}\n';
    const session = await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
      fileName: 'apply-session.jsonl',
      sessionJsonl,
      modifiedAt: coldModifiedAt,
    });

    const discovered: DiscoveredSession = {
      id: 'apply-session',
      provider: 'codex',
      title: 'apply pack unpack',
      slug: 'apply-pack-unpack',
      originalPath: session.path,
      modifiedAt: coldModifiedAt,
      sizeBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      sourceKind: 'file',
    };

    const providers: ReadonlyArray<ProviderAdapter> = [
      createArchiveProvider({
        id: 'codex',
        mode: 'archive',
        rootRelative: join('.codex', 'sessions'),
        discover: () => Promise.resolve([discovered]),
      }),
    ];

    const packReport = await packProviderSessions({
      home,
      vaultPath,
      providers,
      olderThan: '7d',
      olderThanMs: 7 * 24 * 60 * 60 * 1000,
      now,
      apply: true,
      compression: copyCompression,
    });

    expect(packReport.rows).toEqual([
      expect.objectContaining({
        provider: 'codex',
        status: 'packed',
        packedSessions: 1,
        touchedOriginals: true,
      }),
    ]);
    // Packed path keeps a listable stub so GUIs can still see the session.
    const stubAfterPack = JSON.parse(await readFile(session.path, 'utf8')) as {
      agentSessionPack: string;
    };
    expect(stubAfterPack.agentSessionPack).toBe('agent-session-pack-archived-stub');

    const unpackReport = await unpackProviderSessions({
      home,
      vaultPath,
      providers,
      apply: true,
      compression: copyCompression,
    });

    expect(unpackReport.rows).toEqual([
      expect.objectContaining({
        provider: 'codex',
        status: 'restored',
        restoredSessions: 1,
        touchedOriginals: true,
      }),
    ]);
    await expect(readFile(session.path, 'utf8')).resolves.toBe(sessionJsonl);

    const alreadyPresent = await unpackProviderSessions({
      home,
      vaultPath,
      providers,
      apply: true,
      compression: copyCompression,
    });

    expect(alreadyPresent.rows).toEqual([
      expect.objectContaining({
        provider: 'codex',
        status: 'already-present',
        alreadyPresentSessions: 1,
        restoredSessions: 0,
        touchedOriginals: false,
      }),
    ]);
  });
});

interface ArchivedSessionRequest {
  readonly home: string;
  readonly sessionId: string;
  readonly title: string;
  readonly vaultPath?: string;
}

async function writeArchivedSession(
  request: ArchivedSessionRequest,
): Promise<{ readonly originalPath: string; readonly sessionJsonl: string }> {
  const vaultPath = request.vaultPath ?? join(request.home, '.agent-session-pack');
  const originalPath = join(request.home, '.codex', 'sessions', `${request.sessionId}.jsonl`);
  const archivePath = join(vaultPath, 'archives', 'codex', `${request.sessionId}.jsonl.zst`);
  const sessionJsonl = `{"type":"user","text":"${request.title}"}\n`;

  await mkdir(join(vaultPath, 'archives', 'codex'), { recursive: true });
  await writeFile(archivePath, sessionJsonl);
  await writeSessionManifest(join(vaultPath, 'manifests', 'codex', `${request.sessionId}.json`), {
    sessionId: request.sessionId,
    provider: 'codex',
    title: request.title,
    slug: request.title.toLowerCase().replaceAll(' ', '-'),
    originalPath,
    archivePath,
    sourceSha256: createHash('sha256').update(sessionJsonl).digest('hex'),
    sourceBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
    archiveBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
    archivedAt: '2026-07-01T00:00:00.000Z',
    sourceKind: 'file',
  });

  return { originalPath, sessionJsonl };
}

describe('restore command', () => {
  const stdoutWrites: string[] = [];
  const stderrWrites: string[] = [];

  beforeEach(() => {
    stdoutWrites.length = 0;
    stderrWrites.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exits with code 2 when selector is missing', async () => {
    const commandExit = await runRestoreCommand({
      selector: undefined,
      provider: undefined,
      to: undefined,
      json: true,
      home: '/tmp/synthetic-home',
    });

    expect(stderrWrites.join('')).toContain(
      'Missing selector. Use agent-session-pack restore <selector>.',
    );
    expect(commandExit.exitCode).toBe(2);
  });

  it('restores an archived session without requiring lifecycle enable', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-restore-cmd-'));
    const vaultPath = join(home, '.agent-session-pack');
    const session = await writeArchivedSession({
      home,
      sessionId: 'cold',
      title: 'manual restore',
    });

    const commandExit = await runRestoreCommand({
      home,
      vaultPath,
      selector: 'codex:cold',
      provider: undefined,
      to: 'original',
      json: true,
      compression: copyCompression,
    });

    expect(commandExit.exitCode).toBe(0);
    expect(JSON.parse(stdoutWrites.join(''))).toMatchObject({
      command: 'restore',
      status: 'restored',
      sessionId: 'cold',
      provider: 'codex',
    });
    await expect(readFile(session.originalPath, 'utf8')).resolves.toBe(session.sessionJsonl);
    await rm(home, { recursive: true, force: true });
  });

  it('restores a session packed before manifests said file or folder as a file', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-restore-old-manifest-'));
    const session = await writeArchivedSession({ home, sessionId: 'cold', title: 'old manifest' });
    const manifestPath = join(home, '.agent-session-pack', 'manifests', 'codex', 'cold.json');
    const { sourceKind: _sourceKind, ...oldManifest } = await readSessionManifest(manifestPath);
    await writeFile(manifestPath, JSON.stringify(oldManifest));
    await mkdir(dirname(session.originalPath), { recursive: true });
    await writeArchivedStub({
      originalPath: session.originalPath,
      sessionId: 'cold',
      provider: 'codex',
      sourceKind: 'file',
    });

    const savedManifestText = await readFile(manifestPath, 'utf8');
    expect(savedManifestText).not.toContain('sourceKind');

    const commandExit = await runRestoreCommand({
      home,
      selector: 'codex:cold',
      provider: undefined,
      to: undefined,
      json: true,
      compression: copyCompression,
    });

    expect(commandExit.exitCode).toBe(0);
    await expect(readFile(session.originalPath, 'utf8')).resolves.toBe(session.sessionJsonl);
    await rm(home, { recursive: true, force: true });
  });

  it('refuses a manifest that says neither file nor folder', async function refusesUnknownKind() {
    const home = await mkdtemp(join(tmpdir(), 'asp-restore-unknown-kind-'));
    await writeArchivedSession({ home, sessionId: 'cold', title: 'unknown kind' });
    const manifestPath = join(home, '.agent-session-pack', 'manifests', 'codex', 'cold.json');
    const savedManifest = await readSessionManifest(manifestPath);
    await writeFile(manifestPath, JSON.stringify({ ...savedManifest, sourceKind: 'shortcut' }));

    await expect(readSessionManifest(manifestPath)).rejects.toMatchObject({
      cause: { message: 'Session manifest field sourceKind must be file or directory.' },
    });
    await rm(home, { recursive: true, force: true });
  });

  it('restore, open and ensure-restored look in the vault folder saved at setup', async function usesSavedVault() {
    const home = await mkdtemp(join(tmpdir(), 'asp-restore-saved-vault-'));
    const savedVaultPath = join(home, 'external-drive', 'vault');
    const session = await writeArchivedSession({
      home,
      sessionId: 'cold',
      title: 'saved vault',
      vaultPath: savedVaultPath,
    });
    await writeSetupSettings({
      home,
      config: {
        version: 1,
        providers: ['codex'],
        vaultPath: savedVaultPath,
        coldAfter: '7d',
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-01T00:00:00.000Z',
        restoreOnLaunch: true,
      },
    });
    const sessionFlags = {
      home,
      provider: 'codex',
      session: 'cold',
      json: true,
      compression: copyCompression,
    };

    await runRestoreCommand({ ...sessionFlags, selector: 'codex:cold', to: undefined });
    await expect(readFile(session.originalPath, 'utf8')).resolves.toBe(session.sessionJsonl);

    await rm(session.originalPath);
    await runOpenCommand(sessionFlags);
    await expect(readFile(session.originalPath, 'utf8')).resolves.toBe(session.sessionJsonl);

    await rm(session.originalPath);
    await runEnsureRestoredCommand(sessionFlags);
    await expect(readFile(session.originalPath, 'utf8')).resolves.toBe(session.sessionJsonl);

    await rm(home, { recursive: true, force: true });
  });

  it('restores a session by a unique id prefix', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-restore-prefix-'));
    const pageSession = await writeArchivedSession({
      home,
      sessionId: 'cold-a1',
      title: 'Fix login page',
    });
    await writeArchivedSession({ home, sessionId: 'cold-b2', title: 'Fix login api' });

    const commandExit = await runRestoreCommand({
      home,
      selector: 'cold-a',
      provider: undefined,
      to: undefined,
      json: true,
      compression: copyCompression,
    });

    expect(commandExit.exitCode).toBe(0);
    expect(JSON.parse(stdoutWrites.join(''))).toMatchObject({
      status: 'restored',
      sessionId: 'cold-a1',
    });
    await expect(readFile(pageSession.originalPath, 'utf8')).resolves.toBe(
      pageSession.sessionJsonl,
    );
    await rm(home, { recursive: true, force: true });
  });

  it('lists the candidates and exits 2 when the selector is ambiguous', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-restore-ambiguous-'));
    const pageSession = await writeArchivedSession({
      home,
      sessionId: 'cold-a1',
      title: 'Fix login page',
    });
    await writeArchivedSession({ home, sessionId: 'cold-b2', title: 'Fix login api' });

    const commandExit = await runRestoreCommand({
      home,
      selector: 'fix login',
      provider: undefined,
      to: undefined,
      json: true,
      compression: copyCompression,
    });

    expect(commandExit.exitCode).toBe(2);
    expect(JSON.parse(stdoutWrites.join(''))).toMatchObject({
      status: 'ambiguous-selector',
      candidates: [
        { provider: 'codex', sessionId: 'cold-a1', title: 'Fix login page' },
        { provider: 'codex', sessionId: 'cold-b2', title: 'Fix login api' },
      ],
    });
    await expect(readFile(pageSession.originalPath, 'utf8')).rejects.toThrow();
    await rm(home, { recursive: true, force: true });
  });
});

describe('ensure-restored command', () => {
  const stdoutWrites: string[] = [];
  const stderrWrites: string[] = [];

  beforeEach(() => {
    stdoutWrites.length = 0;
    stderrWrites.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exits 1 with JSON when restore-on-launch is disabled', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-ensure-disabled-'));
    const vaultPath = join(home, '.agent-session-pack');

    await writeSetupSettings({
      home,
      config: {
        version: 1,
        providers: ['codex'],
        vaultPath,
        coldAfter: '7d',
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-01T00:00:00.000Z',
        restoreOnLaunch: false,
      },
    });

    const commandExit = await runEnsureRestoredCommand({
      home,
      vaultPath,
      provider: 'codex',
      session: 'cold',
      json: true,
      compression: copyCompression,
    });

    expect(commandExit.exitCode).toBe(1);
    expect(JSON.parse(stdoutWrites.join(''))).toMatchObject({
      command: 'ensure-restored',
      status: 'lifecycle-disabled',
      restoreOnLaunchEnabled: false,
    });
    await rm(home, { recursive: true, force: true });
  });

  it('restores a missing archived session when lifecycle is enabled', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-ensure-restore-'));
    const vaultPath = join(home, '.agent-session-pack');
    const originalPath = join(home, '.codex', 'sessions', 'cold.jsonl');
    const archivePath = join(vaultPath, 'archives', 'codex', 'cold.jsonl.zst');
    const sessionJsonl = '{"type":"user","text":"ensure"}\n';
    const originSha256 = createHash('sha256').update(sessionJsonl).digest('hex');

    await mkdir(join(vaultPath, 'archives', 'codex'), { recursive: true });
    await writeFile(archivePath, sessionJsonl);
    await writeSessionManifest(join(vaultPath, 'manifests', 'codex', 'cold.json'), {
      sessionId: 'cold',
      provider: 'codex',
      title: 'ensure',
      slug: 'ensure',
      originalPath,
      archivePath,
      sourceSha256: originSha256,
      sourceBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      archiveBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      archivedAt: '2026-07-01T00:00:00.000Z',
      sourceKind: 'file',
    });
    await writeSetupSettings({
      home,
      config: {
        version: 1,
        providers: ['codex'],
        vaultPath,
        coldAfter: '7d',
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-01T00:00:00.000Z',
        restoreOnLaunch: true,
      },
    });

    const commandExit = await runEnsureRestoredCommand({
      home,
      vaultPath,
      provider: 'codex',
      session: 'cold',
      json: true,
      compression: copyCompression,
    });

    expect(commandExit.exitCode).toBe(0);
    expect(JSON.parse(stdoutWrites.join(''))).toMatchObject({
      command: 'ensure-restored',
      status: 'restored',
      provider: 'codex',
      sessionId: 'cold',
      originalPath,
    });
    await expect(readFile(originalPath, 'utf8')).resolves.toBe(sessionJsonl);
    await rm(home, { recursive: true, force: true });
  });
});

describe('open command', () => {
  const stdoutWrites: string[] = [];

  beforeEach(() => {
    stdoutWrites.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('auto-restores a packed session on open lookup', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-open-'));
    const vaultPath = join(home, '.agent-session-pack');
    const originalPath = join(home, '.codex', 'sessions', 'cold.jsonl');
    const archivePath = join(vaultPath, 'archives', 'codex', 'cold.jsonl.zst');
    const sessionJsonl = '{"type":"user","text":"open me"}\n';
    const originSha256 = createHash('sha256').update(sessionJsonl).digest('hex');

    await mkdir(join(vaultPath, 'archives', 'codex'), { recursive: true });
    await writeFile(archivePath, sessionJsonl);
    await writeSessionManifest(join(vaultPath, 'manifests', 'codex', 'cold.json'), {
      sessionId: 'cold',
      provider: 'codex',
      title: 'open me',
      slug: 'open-me',
      originalPath,
      archivePath,
      sourceSha256: originSha256,
      sourceBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      archiveBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      archivedAt: '2026-07-01T00:00:00.000Z',
      sourceKind: 'file',
    });

    const commandExit = await runOpenCommand({
      home,
      vaultPath,
      provider: 'codex',
      session: 'cold',
      json: true,
      compression: copyCompression,
      now: new Date('2026-07-07T00:00:00.000Z'),
    });

    expect(commandExit.exitCode).toBe(0);
    expect(JSON.parse(stdoutWrites.join(''))).toMatchObject({
      command: 'open',
      status: 'restored',
      sessionId: 'cold',
      originalPath,
    });
    await expect(readFile(originalPath, 'utf8')).resolves.toBe(sessionJsonl);
    await rm(home, { recursive: true, force: true });
  });

  it('counts a restored or already present session as used, but not a changed one', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-open-used-'));
    const session = await writeArchivedSession({ home, sessionId: 'cold', title: 'open twice' });
    const openFlags = {
      home,
      provider: 'codex',
      session: 'cold',
      json: true,
      compression: copyCompression,
    };

    await runOpenCommand(openFlags);
    await runOpenCommand(openFlags);
    await appendFile(session.originalPath, '{"type":"user","text":"new message"}\n');
    const changedSessionExit = await runOpenCommand(openFlags);

    const accessLog = await readFile(
      createAccessLogPath(join(home, '.agent-session-pack')),
      'utf8',
    );
    expect(accessLog.trim().split('\n')).toHaveLength(2);
    expect(changedSessionExit.exitCode).toBe(2);
    await rm(home, { recursive: true, force: true });
  });
});

function createWorkspaceUnpackCommand(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'agent-session-pack-unpack-command-'));
}

function createColdCodexSession(
  home: string,
): Promise<{ readonly path: string; readonly sessionJsonl: string }> {
  return writeColdSession({
    home,
    relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
    fileName: 'session-old.jsonl',
    sessionJsonl: '{"type":"user","text":"pack every provider"}\n',
    modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
  });
}

describe('unpackCommand', () => {
  const originalHome = process.env.HOME;
  const writes: string[] = [];

  beforeEach(() => {
    writes.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    vi.restoreAllMocks();
  });

  it('unpacks every archived provider session back to the original path', async () => {
    const home = await createWorkspaceUnpackCommand();
    const vaultPath = join(home, '.agent-session-pack-test');
    const session = await createColdCodexSession(home);
    process.env.HOME = home;

    await runPackCommand({
      allProviders: true,
      apply: true,
      compression: copyCompression,
      confirmed: true,
      dryRun: undefined,
      json: true,
      olderThan: '7d',
      provider: undefined,
      vaultPath,
      yes: true,
      now: new Date('2026-07-06T12:00:00.000Z'),
    });

    await runUnpackCommand({
      allProviders: true,
      apply: true,
      compression: copyCompression,
      confirmed: true,
      json: undefined,
      provider: undefined,
      vaultPath,
      yes: true,
    });

    await expect(readFile(session.path, 'utf8')).resolves.toBe(session.sessionJsonl);
    expect(writes.join('')).toContain('Unpack all providers');
    expect(writes.join('')).toContain('restored');
  });

  it('unpack exits with code 1 when HOME is unset', async () => {
    delete process.env.HOME;

    const commandExit = await runUnpackCommand({
      allProviders: true,
      apply: undefined,
      compression: copyCompression,
      confirmed: undefined,
      json: true,
      provider: undefined,
      yes: undefined,
    });

    expect(commandExit.exitCode).toBe(1);
    const stderr = writes.join('');
    expect(stderr).toContain('HOME is not set.');
    expect(stderr).toContain('vault and config paths');
  });

  it('unpack cancels apply without confirmation and sets exit code 2', async () => {
    const home = await createWorkspaceUnpackCommand();
    process.env.HOME = home;

    const commandExit = await runUnpackCommand({
      allProviders: true,
      apply: true,
      compression: copyCompression,
      confirmed: false,
      home,
      json: true,
      provider: undefined,
      vaultPath: join(home, '.agent-session-pack-test'),
      yes: undefined,
    });

    expect(commandExit.exitCode).toBe(2);
    expect(writes.join('')).toContain('Cancelled. Re-run with --apply and confirm with y');
  });

  it('unpack stops at an unknown agent without printing a report', async () => {
    const home = await createWorkspaceUnpackCommand();

    const commandExit = await runUnpackCommand({
      allProviders: undefined,
      apply: undefined,
      compression: copyCompression,
      confirmed: undefined,
      home,
      json: true,
      provider: 'codx',
      vaultPath: join(home, '.agent-session-pack-test'),
      yes: undefined,
    });

    expect(commandExit.exitCode).toBe(2);
    expect(writes.join('')).toBe('Unknown provider: codx\n');
  });

  it('unpack writes JSON report for empty vault dry-run', async () => {
    const home = await createWorkspaceUnpackCommand();
    process.env.HOME = home;

    const commandExit = await runUnpackCommand({
      allProviders: true,
      apply: false,
      compression: copyCompression,
      confirmed: undefined,
      home,
      json: true,
      provider: 'codex',
      vaultPath: join(home, '.agent-session-pack-test'),
      yes: undefined,
    });

    const printedDocument = JSON.parse(writes.join('')) as {
      readonly rows: ReadonlyArray<unknown>;
    };
    expect(Array.isArray(printedDocument.rows)).toBe(true);
    expect(commandExit.exitCode).toBe(0);
  });

  it('packs into and unpacks from the vault folder saved in setup', async () => {
    const home = await createWorkspaceUnpackCommand();
    const savedVaultPath = join(home, 'external-drive', 'vault');
    const session = await createColdCodexSession(home);
    await saveVaultPath(home, savedVaultPath);

    await runPackCommand({
      allProviders: true,
      apply: true,
      compression: copyCompression,
      confirmed: true,
      dryRun: undefined,
      home,
      json: true,
      olderThan: '7d',
      provider: undefined,
      yes: true,
    });

    await expect(listVaultSessionManifests(savedVaultPath)).resolves.toHaveLength(1);
    await expect(
      listVaultSessionManifests(join(home, '.agent-session-pack')),
    ).resolves.toHaveLength(0);

    await runUnpackCommand({
      allProviders: true,
      apply: true,
      compression: copyCompression,
      confirmed: true,
      home,
      json: true,
      provider: undefined,
      yes: true,
    });

    await expect(readFile(session.path, 'utf8')).resolves.toBe(session.sessionJsonl);
  });

  it('says where sessions packed by an earlier version are when setup saved another folder', async () => {
    const home = await createWorkspaceUnpackCommand();
    const defaultVaultPath = join(home, '.agent-session-pack');
    await createColdCodexSession(home);
    await runPackCommand({
      allProviders: true,
      apply: true,
      compression: copyCompression,
      confirmed: true,
      dryRun: undefined,
      home,
      json: true,
      olderThan: '7d',
      provider: undefined,
      yes: true,
    });
    await saveVaultPath(home, join(home, 'external-drive', 'vault'));
    writes.length = 0;

    await runUnpackCommand({
      allProviders: true,
      apply: false,
      compression: copyCompression,
      home,
      json: undefined,
      provider: undefined,
      yes: undefined,
    });

    expect(writes.join('')).toContain(`Packed sessions still in ${defaultVaultPath}: 1.`);
  });

  it('stops pointing at the default folder once its sessions are restored', async () => {
    const home = await createWorkspaceUnpackCommand();
    const unpackFlags = {
      allProviders: true,
      apply: true,
      compression: copyCompression,
      confirmed: true,
      home,
      json: undefined,
      provider: undefined,
      yes: true,
    };
    await createColdCodexSession(home);
    await runPackCommand({ ...unpackFlags, dryRun: undefined, olderThan: '7d' });
    await runUnpackCommand(unpackFlags);
    await saveVaultPath(home, join(home, 'external-drive', 'vault'));
    writes.length = 0;

    await runUnpackCommand(unpackFlags);

    expect(writes.join('')).not.toContain('Packed sessions still in');
  });
});

async function saveVaultPath(home: string, vaultPath: string): Promise<void> {
  await writeSetupSettings({
    home,
    config: {
      version: 1,
      providers: ['codex'],
      vaultPath,
      coldAfter: '7d',
      createdAt: '2026-07-07T00:00:00.000Z',
      updatedAt: '2026-07-07T00:00:00.000Z',
    },
  });
}

function createConflictWorkspace(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'agent-session-pack-restore-conflict-'));
}

async function packOneCodexSession(
  home: string,
  session: DiscoveredSession,
): Promise<SessionManifest> {
  function listCodexSession(): Promise<DiscoveredSession[]> {
    return Promise.resolve([session]);
  }

  const vaultPath = join(home, '.agent-session-pack-test');
  await packProviderSessions({
    home,
    vaultPath,
    providers: [
      createArchiveProvider({
        id: 'codex',
        mode: 'archive',
        rootRelative: join('.codex', 'sessions'),
        discover: listCodexSession,
      }),
    ],
    olderThan: '7d',
    olderThanMs: 7 * 24 * 60 * 60 * 1000,
    now: new Date('2026-07-06T12:00:00.000Z'),
    apply: true,
    compression: copyCompression,
  });
  const manifests = await listVaultSessionManifests(vaultPath);
  const packedManifest = manifests[0];

  if (packedManifest == null) {
    throw new Error(`Expected ${session.originalPath} to be packed`);
  }

  return packedManifest;
}

describe('restoreManifest with an opened stub', () => {
  it('keeps new data from an opened file stub beside the restored session', async () => {
    const home = await createConflictWorkspace();
    const sessionJsonl = '{"type":"user","text":"before pack"}\n';
    const session = await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
      fileName: 'opened.jsonl',
      sessionJsonl,
      modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
    });
    await packOneCodexSession(home, {
      id: 'opened',
      provider: 'codex',
      title: 'opened',
      slug: 'opened',
      originalPath: session.path,
      modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
      sizeBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      sourceKind: 'file',
    });
    const lateLine = '{"type":"user","text":"written into the stub"}\n';
    await appendFile(session.path, lateLine);

    const report = await ensureSessionRestored({
      command: 'restore',
      home,
      vaultPath: join(home, '.agent-session-pack-test'),
      selector: 'opened',
      selectorMatch: 'exact',
      provider: 'codex',
      compression: copyCompression,
      restoreOnLaunchEnabled: true,
      requireLifecycleEnabled: false,
    });

    expect(report.status).toBe('restored');
    expect(report.conflictCopyPath).toContain(`${session.path}.asp-conflict-`);
    expect(report.reason).toBe(
      `new data written after packing was kept at ${report.conflictCopyPath}`,
    );
    await expect(readFile(session.path, 'utf8')).resolves.toBe(sessionJsonl);
    await expect(readFile(report.conflictCopyPath ?? '', 'utf8')).resolves.toContain(lateLine);
  });

  it('keeps new files from an opened folder stub without the stub marker', async () => {
    const home = await createConflictWorkspace();
    const sessionsRoot = join(home, '.codex', 'sessions');
    await mkdir(sessionsRoot, { recursive: true });
    const sessionFolder = await writeSessionDirectory(sessionsRoot);
    const manifest = await packOneCodexSession(home, {
      id: 'opened-folder',
      provider: 'codex',
      title: 'opened folder',
      slug: 'opened-folder',
      originalPath: sessionFolder,
      modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
      sizeBytes: 64,
      sourceKind: 'directory',
    });
    await writeFile(join(sessionFolder, 'late.jsonl'), '{"text":"late"}\n');

    const manifestRestore = await restoreManifest({
      compression: copyCompression,
      home,
      manifest,
      vaultPath: join(home, '.agent-session-pack-test'),
    });
    const conflictCopyPath = manifestRestore.conflictCopyPath ?? '';

    expect(manifestRestore.status).toBe('restored');
    await expect(readFile(join(sessionFolder, 'updates.jsonl'), 'utf8')).resolves.toContain(
      'hello',
    );
    await expect(readdir(sessionFolder)).resolves.not.toContain('late.jsonl');
    await expect(readdir(conflictCopyPath)).resolves.toEqual(['late.jsonl']);
  });

  it('keeps the placeholder of a folder session when its archive is damaged', async function keepsFolderPlaceholder() {
    const home = await createConflictWorkspace();
    const sessionsRoot = join(home, '.codex', 'sessions');
    await mkdir(sessionsRoot, { recursive: true });
    const sessionFolder = await writeSessionDirectory(sessionsRoot);
    const manifest = await packOneCodexSession(home, {
      id: 'damaged-folder',
      provider: 'codex',
      title: 'damaged folder',
      slug: 'damaged-folder',
      originalPath: sessionFolder,
      modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
      sizeBytes: 64,
      sourceKind: 'directory',
    });
    await writeFile(manifest.archivePath, 'damaged archive');

    await expect(
      restoreManifest({
        compression: copyCompression,
        home,
        manifest,
        vaultPath: join(home, '.agent-session-pack-test'),
      }),
    ).rejects.toThrow();

    await expect(findArchivedStubCondition(sessionFolder, 'directory')).resolves.toBe('untouched');
    await expect(readdir(sessionsRoot)).resolves.toEqual(['session-dir']);
  });

  it('keeps data that an agent writes into the placeholder during the restore', async function keepsNewData() {
    const home = await createConflictWorkspace();
    const sessionJsonl = '{"type":"user","text":"before pack"}\n';
    const session = await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
      fileName: 'busy.jsonl',
      sessionJsonl,
      modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
    });
    const manifest = await packOneCodexSession(home, {
      id: 'busy',
      provider: 'codex',
      title: 'busy',
      slug: 'busy',
      originalPath: session.path,
      modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
      sizeBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      sourceKind: 'file',
    });
    const newLine = '{"type":"user","text":"written during the restore"}\n';

    await expect(
      restoreManifest({
        compression: {
          compress: copyCompression.compress,
          async decompress(paths) {
            await appendFile(session.path, newLine);
            return copyCompression.decompress(paths);
          },
        },
        home,
        manifest,
        vaultPath: join(home, '.agent-session-pack-test'),
      }),
    ).rejects.toThrow('a new file or folder is already there');

    await expect(readFile(session.path, 'utf8')).resolves.toContain(newLine);
  });

  it('keeps a file that an agent adds to a folder placeholder during the restore', async function keepsNewFile() {
    const home = await createConflictWorkspace();
    const sessionsRoot = join(home, '.codex', 'sessions');
    await mkdir(sessionsRoot, { recursive: true });
    const sessionFolder = await writeSessionDirectory(sessionsRoot);
    const manifest = await packOneCodexSession(home, {
      id: 'busy-folder',
      provider: 'codex',
      title: 'busy folder',
      slug: 'busy-folder',
      originalPath: sessionFolder,
      modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
      sizeBytes: 64,
      sourceKind: 'directory',
    });
    const newFilePath = join(sessionFolder, 'new.jsonl');

    await expect(
      restoreManifest({
        compression: {
          compress: copyCompression.compress,
          async decompress(paths) {
            await writeFile(newFilePath, 'written during the restore');
            return copyCompression.decompress(paths);
          },
        },
        home,
        manifest,
        vaultPath: join(home, '.agent-session-pack-test'),
      }),
    ).rejects.toThrow('a new file or folder is already there');

    await expect(readFile(newFilePath, 'utf8')).resolves.toBe('written during the restore');
  });

  it('names the kept copy of new data when the restore itself fails', async () => {
    const home = await createConflictWorkspace();
    const sessionJsonl = '{"type":"user","text":"before pack"}\n';
    const session = await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
      fileName: 'broken.jsonl',
      sessionJsonl,
      modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
    });
    const manifest = await packOneCodexSession(home, {
      id: 'broken',
      provider: 'codex',
      title: 'broken',
      slug: 'broken',
      originalPath: session.path,
      modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
      sizeBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      sourceKind: 'file',
    });
    const lateLine = '{"type":"user","text":"written into the stub"}\n';
    await appendFile(session.path, lateLine);
    await writeFile(manifest.archivePath, 'damaged archive');

    await expect(
      restoreManifest({
        compression: copyCompression,
        home,
        manifest,
        vaultPath: join(home, '.agent-session-pack-test'),
      }),
    ).rejects.toThrow(`New data written after packing was kept at ${session.path}.asp-conflict-`);

    const sessionFolderNames = await readdir(dirname(session.path));

    function isConflictCopyName(name: string): boolean {
      return name.startsWith('broken.jsonl.asp-conflict-');
    }

    const filteringConflictCopyNames = sessionFolderNames.filter(isConflictCopyName);
    expect(filteringConflictCopyNames).toHaveLength(1);
  });
});

describe('restoreManifest path check', () => {
  it('refuses a manifest whose original path is outside the provider session folders', async () => {
    const home = await createConflictWorkspace();
    const outsidePath = join(home, '.bashrc');
    const manifest: SessionManifest = {
      sessionId: 'escape',
      provider: 'codex',
      title: 'escape',
      slug: 'escape',
      originalPath: outsidePath,
      archivePath: join(home, '.agent-session-pack-test', 'archives', 'codex', 'escape.jsonl.zst'),
      sourceSha256: 'sha',
      sourceBytes: 1,
      archivedAt: '2026-07-01T00:00:00.000Z',
      sourceKind: 'file',
    };

    await expect(
      restoreManifest({
        compression: copyCompression,
        home,
        manifest,
        vaultPath: join(home, '.agent-session-pack-test'),
      }),
    ).rejects.toThrow(`${outsidePath} is outside the`);
    await expect(stat(outsidePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a manifest whose original path is the session folder itself', async () => {
    const home = await createConflictWorkspace();
    const sessionsRoot = join(home, '.codex', 'sessions');
    const manifest: SessionManifest = {
      sessionId: 'root',
      provider: 'codex',
      title: 'root',
      slug: 'root',
      originalPath: sessionsRoot,
      archivePath: join(home, '.agent-session-pack-test', 'archives', 'codex', 'root.tar.zst'),
      sourceSha256: 'sha',
      sourceBytes: 1,
      archivedAt: '2026-07-01T00:00:00.000Z',
      sourceKind: 'directory',
    };

    await expect(
      restoreManifest({
        compression: copyCompression,
        home,
        manifest,
        vaultPath: join(home, '.agent-session-pack-test'),
      }),
    ).rejects.toThrow(`${sessionsRoot} is outside the`);
  });
});
