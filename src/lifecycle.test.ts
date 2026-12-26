import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import type * as NodeFs from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAccessLogPath,
  isSessionAccessedSince,
  saveSessionAccess,
} from './lifecycle/access-log.js';
import { packColdSessionsOnClose } from './lifecycle/close-pack.js';
import { runLifecycleCommand } from './lifecycle/lifecycle-command.js';
import { runMaintainCommand } from './lifecycle/maintain-command.js';
import { runPreflightCommand } from './lifecycle/preflight-command.js';
import { extractSessionIdsFromArgv } from './lifecycle/session-arguments.js';
import { watchSessionStubs } from './lifecycle/stub-watch.js';
import { runWatchCommand } from './lifecycle/watch-command.js';
import { createWrapperScript, quoteForBash } from './lifecycle/wrapper-script.js';
import { createWrappersBinPath, installLifecycleWrappers } from './lifecycle/wrappers.js';
import { allProviders } from './providers/all.js';
import type { DiscoveredSession, ProviderAdapter } from './providers/types.js';
import { ensureSessionRestored } from './restore/find-and-restore.js';
import {
  createSettingsPath,
  findChosenProviders,
  type SetupSettings,
  writeSetupSettings,
} from './setup/settings.js';
import { copyCompression, createArchiveProvider, writeColdSession } from './testing/sessions.js';
import type { CompressionAdapter } from './vault/compression.js';
import { listVaultSessionManifests, writeSessionManifest } from './vault/manifest.js';
import { writeArchivedStub } from './vault/stub.js';

describe('sessionAccess', () => {
  it('extracts session ids from resume-style argv', () => {
    expect(
      extractSessionIdsFromArgv(['resume', '019fe213-8c3a-74a1-96bc-e1a9a02a4047', '--json']),
    ).toContain('019fe213-8c3a-74a1-96bc-e1a9a02a4047');

    expect(extractSessionIdsFromArgv(['--session', 'cold-session', 'other'])).toEqual([
      'cold-session',
    ]);
  });

  it('records and detects recent session access', async () => {
    const vaultPath = await mkdtemp(join(tmpdir(), 'asp-access-'));
    const now = new Date('2026-07-07T12:00:00.000Z');

    await saveSessionAccess({
      vaultPath,
      provider: 'codex',
      sessionId: 'cold',
      accessedAt: now,
    });

    const logPath = createAccessLogPath(vaultPath);
    const lines = (await readFile(logPath, 'utf8')).trim().split('\n');
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      provider: 'codex',
      sessionId: 'cold',
    });

    expect(
      isSessionAccessedSince({
        events: [
          {
            provider: 'codex',
            sessionId: 'cold',
            accessedAt: now.toISOString(),
          },
        ],
        provider: 'codex',
        sessionId: 'cold',
        sinceMs: now.getTime() - 1000,
      }),
    ).toBe(true);

    await rm(vaultPath, { recursive: true, force: true });
  });
});

describe('installLifecycleWrappers', () => {
  it('does not install a wrapper for cursor or devin', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agent-session-pack-wrappers-'));
    const vaultPath = join(home, 'vault');

    await installLifecycleWrappers({
      vaultPath,
      cliEntrypoint: '/usr/bin/agent-session-pack',
    });
    const names = await readdir(createWrappersBinPath(vaultPath));

    expect(names).toContain('codex');
    expect(names).not.toContain('cursor');
    expect(names).not.toContain('devin');
  });
});

const nowPackColdSessionsOnClose = new Date('2026-07-08T12:00:00.000Z');
const coldModifiedAtPackColdSessionsOnClose = new Date('2026-06-01T12:00:00.000Z');

function createWorkspace(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'agent-session-pack-close-pack-'));
}

function createSettings(vaultPath: string, packOnAgentExit: boolean | undefined): SetupSettings {
  return {
    version: 1,
    providers: ['codex'],
    vaultPath,
    coldAfter: '7d',
    createdAt: nowPackColdSessionsOnClose.toISOString(),
    updatedAt: nowPackColdSessionsOnClose.toISOString(),
    restoreOnLaunch: true,
    packOnAgentExit,
  };
}

describe('packColdSessionsOnClose', () => {
  it('packs a cold session into a stub and restores the same bytes', async () => {
    const home = await createWorkspace();
    const vaultPath = join(home, 'vault');
    const sessionJsonl = '{"type":"user","text":"close pack"}\n';
    const session = await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
      fileName: 'cold.jsonl',
      sessionJsonl,
      modifiedAt: coldModifiedAtPackColdSessionsOnClose,
    });
    const sourceSha256 = createHash('sha256').update(sessionJsonl).digest('hex');

    await packColdSessionsOnClose({
      home,
      provider: 'codex',
      settings: createSettings(vaultPath, true),
      now: nowPackColdSessionsOnClose,
      compression: copyCompression,
      providers: [
        createCodexProvider(session.path, sessionJsonl, coldModifiedAtPackColdSessionsOnClose),
      ],
    });

    const stub = JSON.parse(await readFile(session.path, 'utf8')) as {
      agentSessionPack: string;
    };
    const manifests = await listVaultSessionManifests(vaultPath);

    expect(stub.agentSessionPack).toBe('agent-session-pack-archived-stub');
    expect(manifests).toHaveLength(1);
    expect(manifests[0]?.sourceSha256).toBe(sourceSha256);

    const restored = await ensureSessionRestored({
      command: 'ensure-restored',
      home,
      vaultPath,
      selector: 'cold',
      selectorMatch: 'exact',
      provider: 'codex',
      compression: copyCompression,
      restoreOnLaunchEnabled: true,
      requireLifecycleEnabled: true,
    });

    expect(restored.status).toBe('restored');
    await expect(readFile(session.path, 'utf8')).resolves.toBe(sessionJsonl);
  });

  it('leaves a young session as a normal file', async () => {
    const home = await createWorkspace();
    const vaultPath = join(home, 'vault');
    const sessionJsonl = '{"type":"user","text":"still warm"}\n';
    const session = await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '07', '08'),
      fileName: 'warm.jsonl',
      sessionJsonl,
      modifiedAt: nowPackColdSessionsOnClose,
    });

    await packColdSessionsOnClose({
      home,
      provider: 'codex',
      settings: createSettings(vaultPath, true),
      now: nowPackColdSessionsOnClose,
      compression: copyCompression,
      providers: [
        createCodexProvider(session.path, sessionJsonl, nowPackColdSessionsOnClose, 'warm'),
      ],
    });

    await expect(readFile(session.path, 'utf8')).resolves.toBe(sessionJsonl);
  });

  it.each([
    ['is turned off', false],
    ['is missing from old settings', undefined],
  ])('does not pack when packOnAgentExit %s', async (_situation, packOnAgentExit) => {
    const home = await createWorkspace();
    const vaultPath = join(home, 'vault');
    const sessionJsonl = '{"type":"user","text":"old settings"}\n';
    const session = await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
      fileName: 'old.jsonl',
      sessionJsonl,
      modifiedAt: coldModifiedAtPackColdSessionsOnClose,
    });
    const settings = createSettings(vaultPath, packOnAgentExit);

    await packColdSessionsOnClose({
      home,
      provider: 'codex',
      settings,
      now: nowPackColdSessionsOnClose,
      compression: copyCompression,
      providers: [
        createCodexProvider(
          session.path,
          sessionJsonl,
          coldModifiedAtPackColdSessionsOnClose,
          'old',
        ),
      ],
    });

    await expect(readFile(session.path, 'utf8')).resolves.toBe(sessionJsonl);
  });

  it('packs on exit only the agents chosen in setup', async () => {
    const home = await createWorkspace();
    const vaultPath = join(home, 'vault');
    const session = await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
      fileName: 'late-fee.jsonl',
      sessionJsonl: '{"type":"user","text":"late fee"}\n',
      modifiedAt: coldModifiedAtPackColdSessionsOnClose,
    });
    const settings = createSettings(vaultPath, true);
    const closedCodex = {
      home,
      provider: 'codex' as const,
      now: nowPackColdSessionsOnClose,
      compression: copyCompression,
    };

    await packColdSessionsOnClose({
      ...closedCodex,
      settings: { ...settings, providers: ['claude'] },
    });

    await expect(listVaultSessionManifests(vaultPath)).resolves.toHaveLength(0);

    await packColdSessionsOnClose({
      ...closedCodex,
      settings: { ...settings, providers: ['codex'] },
    });

    const manifests = await listVaultSessionManifests(vaultPath);
    expect(manifests.map((manifest) => manifest.originalPath)).toEqual([session.path]);
  });

  it('leaves a backup-only cursor store unchanged', async () => {
    const home = await createWorkspace();
    const vaultPath = join(home, 'vault');
    const sessionJsonl = '{"type":"user","text":"cursor backup"}\n';
    const session = await writeColdSession({
      home,
      relativeDir: join('.cursor', 'projects', 'demo'),
      fileName: 'backup.jsonl',
      sessionJsonl,
      modifiedAt: coldModifiedAtPackColdSessionsOnClose,
    });
    const discovered: DiscoveredSession = {
      id: 'backup',
      provider: 'cursor',
      title: 'cursor backup',
      slug: 'cursor-backup',
      originalPath: session.path,
      modifiedAt: coldModifiedAtPackColdSessionsOnClose,
      sizeBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
      sourceKind: 'file',
    };
    const provider: ProviderAdapter = createArchiveProvider({
      id: 'cursor',
      mode: 'backup-only',
      rootRelative: join('.cursor', 'projects'),
      discover: () => Promise.resolve([discovered]),
    });

    await packColdSessionsOnClose({
      home,
      provider: 'cursor',
      settings: {
        ...createSettings(vaultPath, true),
        providers: ['cursor'],
      },
      now: nowPackColdSessionsOnClose,
      compression: copyCompression,
      providers: [provider],
    });

    await expect(readFile(session.path, 'utf8')).resolves.toBe(sessionJsonl);
  });
});

function createCodexProvider(
  sessionPath: string,
  sessionJsonl: string,
  modifiedAt: Date,
  sessionId = 'cold',
): ProviderAdapter {
  const discovered: DiscoveredSession = {
    id: sessionId,
    provider: 'codex',
    title: sessionId,
    slug: sessionId,
    originalPath: sessionPath,
    modifiedAt,
    sizeBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
    sourceKind: 'file',
  };

  return createArchiveProvider({
    id: 'codex',
    mode: 'archive',
    rootRelative: join('.codex', 'sessions'),
    discover: () => Promise.resolve([discovered]),
  });
}

const watchListeners = vi.hoisted(() => new Map<string, () => void>());

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();

  return {
    ...actual,
    watch: (path: string, settings: NodeFs.WatchOptions, listener: () => void) => {
      watchListeners.set(path, listener);
      return actual.watch(path, settings, listener);
    },
  };
});

interface WatchRun {
  readonly events: string[];
  readonly stop: () => Promise<void>;
}

async function writeArchivedCodexStub(
  home: string,
  vaultPath = join(home, '.agent-session-pack'),
): Promise<{
  readonly vaultPath: string;
  readonly filePath: string;
  readonly sessionJsonl: string;
}> {
  const filePath = join(home, '.codex', 'sessions', 'cold.jsonl');
  const archivePath = join(vaultPath, 'archives', 'codex', 'cold.jsonl.zst');
  const sessionJsonl = '{"type":"user","text":"watch restore"}\n';

  await mkdir(join(vaultPath, 'archives', 'codex'), { recursive: true });
  await mkdir(join(home, '.codex', 'sessions'), { recursive: true });
  await writeFile(archivePath, sessionJsonl);
  await writeSessionManifest(join(vaultPath, 'manifests', 'codex', 'cold.json'), {
    sessionId: 'cold',
    provider: 'codex',
    title: 'cold',
    slug: 'cold',
    originalPath: filePath,
    archivePath,
    sourceSha256: createHash('sha256').update(sessionJsonl).digest('hex'),
    sourceBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
    archiveBytes: Buffer.byteLength(sessionJsonl, 'utf8'),
    archivedAt: '2026-07-01T00:00:00.000Z',
    sourceKind: 'file',
  });
  await writeArchivedStub({
    originalPath: filePath,
    sessionId: 'cold',
    provider: 'codex',
    sourceKind: 'file',
  });

  return { vaultPath, filePath, sessionJsonl };
}

function startCodexWatch(
  home: string,
  vaultPath: string,
  compression: CompressionAdapter,
): WatchRun {
  const control = { stopped: false };
  const events: string[] = [];
  const watchPromise = watchSessionStubs({
    home,
    vaultPath,
    provider: 'codex',
    compression,
    pollIntervalMs: 80,
    shouldStop: () => control.stopped,
    onEvent: (event) => {
      events.push(event.status);
    },
  });

  return {
    events,
    stop: () => {
      control.stopped = true;
      return watchPromise;
    },
  };
}

describe('sessionWatch', () => {
  const timers: NodeJS.Timeout[] = [];

  function wait(ms: number): Promise<void> {
    return new Promise((done) => {
      timers.push(setTimeout(done, ms));
    });
  }

  afterEach(() => {
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers.length = 0;
    watchListeners.clear();
  });

  it('materializes a file stub when the provider opens it', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-watch-file-'));
    const session = await writeArchivedCodexStub(home);
    const watchRun = startCodexWatch(home, session.vaultPath, copyCompression);

    await wait(120);
    // The provider touching the stub fires an fs event; rewrite the same stub so it stays untouched.
    const stubDocument = await readFile(session.filePath, 'utf8');
    await writeFile(session.filePath, stubDocument);
    await wait(350);
    await watchRun.stop();

    expect(watchRun.events).toContain('restored');
    await expect(readFile(session.filePath, 'utf8')).resolves.toBe(session.sessionJsonl);
  });

  it('restores once when several fs events arrive for the same stub', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-watch-burst-'));
    const session = await writeArchivedCodexStub(home);
    const decompressedPaths: string[] = [];
    const countingCompression: CompressionAdapter = {
      compress: copyCompression.compress,
      decompress: async ({ archivePath, restoredPath }) => {
        decompressedPaths.push(restoredPath);
        await copyFile(archivePath, restoredPath);
      },
    };
    const watchRun = startCodexWatch(home, session.vaultPath, countingCompression);

    await wait(120);
    const stubListener = watchListeners.get(session.filePath);
    stubListener?.();
    stubListener?.();
    await wait(350);
    await watchRun.stop();

    expect(stubListener).toBeDefined();
    expect(decompressedPaths).toHaveLength(1);
    expect(watchRun.events).toEqual(['restored']);
    await expect(readFile(session.filePath, 'utf8')).resolves.toBe(session.sessionJsonl);
  });
});

describe('lifecycle command', () => {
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

  it('leaves out no agent when it is enabled before setup asked which agents to manage', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-lifecycle-'));

    await runLifecycleCommand({ action: 'enable', json: true, home });
    const chosenProviders = await findChosenProviders(home);

    expect(chosenProviders).toEqual(allProviders);
  });

  it('enables restore-on-launch and reports status as JSON', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-lifecycle-'));
    const now = new Date('2026-07-07T00:00:00.000Z');

    const commandExit = await runLifecycleCommand({
      action: 'enable',
      json: true,
      home,
      now,
    });

    expect(commandExit.exitCode).toBe(0);
    expect(JSON.parse(stdoutWrites.join(''))).toMatchObject({
      command: 'lifecycle',
      action: 'enable',
      restoreOnLaunch: true,
      restoreCacheAfter: '7d',
      configPresent: true,
    });
    const enabled = JSON.parse(stdoutWrites.join('')) as {
      wrappersBin: string;
      pathHint: string;
    };
    expect(enabled.wrappersBin).toContain('.agent-session-pack');
    expect(enabled.pathHint).toContain('PATH=');

    const settingsPath = createSettingsPath(home);
    const settings = JSON.parse(await readFile(settingsPath, 'utf8')) as {
      restoreOnLaunch: boolean;
      packOnAgentExit: boolean;
    };
    expect(settings.restoreOnLaunch).toBe(true);
    expect(settings.packOnAgentExit).toBe(true);
    expect(stderrWrites.join('')).toContain('packOnAgentExit: true');
    expect(stderrWrites.join('')).toContain('vaultPath:');
    expect(stderrWrites.join('')).toContain('coldAfter:');

    stdoutWrites.length = 0;
    await runLifecycleCommand({
      action: 'status',
      json: true,
      home,
    });
    expect(JSON.parse(stdoutWrites.join(''))).toMatchObject({
      restoreOnLaunch: true,
    });

    stdoutWrites.length = 0;
    await runLifecycleCommand({
      action: 'disable',
      json: true,
      home,
      now,
    });
    expect(JSON.parse(stdoutWrites.join(''))).toMatchObject({
      restoreOnLaunch: false,
      packOnAgentExit: false,
      action: 'disable',
    });
    const disabledSettings = JSON.parse(await readFile(settingsPath, 'utf8')) as {
      packOnAgentExit: boolean;
    };
    expect(disabledSettings.packOnAgentExit).toBe(false);

    await rm(home, { recursive: true, force: true });
  });

  it('points the provider wrappers at the running CLI script', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-lifecycle-entry-'));
    const runningCliPath = '/usr/local/lib/agent-session-pack/dist/cli/main.js';
    const argvBeforeTest = [...process.argv];

    process.argv[1] = runningCliPath;
    try {
      await runLifecycleCommand({
        action: 'enable',
        json: true,
        home,
        now: new Date('2026-07-07T00:00:00.000Z'),
      });
    } finally {
      process.argv.splice(0, process.argv.length, ...argvBeforeTest);
    }

    const { wrappersBin } = JSON.parse(stdoutWrites.join('')) as { wrappersBin: string };
    const codexWrapper = await readFile(join(wrappersBin, 'codex'), 'utf8');
    expect(codexWrapper).toContain(`CLI_ENTRY='${runningCliPath}'`);
    expect(codexWrapper).toContain(`NODE_BIN='${process.execPath}'`);
    await rm(home, { recursive: true, force: true });
  });

  it('rejects unknown lifecycle actions', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-lifecycle-bad-'));

    const commandExit = await runLifecycleCommand({
      action: 'explode',
      json: true,
      home,
    });

    expect(commandExit.exitCode).toBe(2);
    expect(stderrWrites.join('')).toContain('Unknown lifecycle action');
    await rm(home, { recursive: true, force: true });
  });
});

describe('watch command', () => {
  const stderrWrites: string[] = [];

  beforeEach(() => {
    stderrWrites.length = 0;
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('explains that the program could not start and fails', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-watch-missing-'));

    const commandExit = await runWatchCommand({
      execArgv: ['no-such-program'],
      home,
      json: undefined,
      pollMs: '100',
      provider: undefined,
    });

    expect(commandExit.exitCode).toBe(1);
    expect(stderrWrites.join('')).toContain('Could not start no-such-program');
    await rm(home, { recursive: true, force: true });
  });

  it('passes on the exit code of the program it runs', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-watch-exit-'));

    const commandExit = await runWatchCommand({
      execArgv: [process.execPath, '-e', 'process.exit(3)'],
      home,
      json: undefined,
      pollMs: '100',
      provider: undefined,
    });

    expect(commandExit.exitCode).toBe(3);
    await rm(home, { recursive: true, force: true });
  });

  it.each([
    ['SIGTERM', 143],
    ['SIGKILL', 137],
  ])('fails when the program it runs is stopped by %s', async (signal, expectedExitCode) => {
    const home = await mkdtemp(join(tmpdir(), 'asp-watch-signal-'));

    const commandExit = await runWatchCommand({
      execArgv: [process.execPath, '-e', `process.kill(process.pid, '${signal}')`],
      home,
      json: undefined,
      pollMs: '100',
      provider: undefined,
    });

    expect(commandExit.exitCode).toBe(expectedExitCode);
    await rm(home, { recursive: true, force: true });
  });
});

describe('preflight command', () => {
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

  it('auto-restores session ids from argv when lifecycle is enabled', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-preflight-'));
    const vaultPath = join(home, '.agent-session-pack');
    const originalPath = join(home, '.codex', 'sessions', 'cold.jsonl');
    const archivePath = join(vaultPath, 'archives', 'codex', 'cold.jsonl.zst');
    const sessionJsonl = '{"type":"user","text":"preflight"}\n';
    const originSha256 = createHash('sha256').update(sessionJsonl).digest('hex');

    await mkdir(join(vaultPath, 'archives', 'codex'), { recursive: true });
    await writeFile(archivePath, sessionJsonl);
    await writeSessionManifest(join(vaultPath, 'manifests', 'codex', 'cold.json'), {
      sessionId: 'cold',
      provider: 'codex',
      title: 'preflight',
      slug: 'preflight',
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

    await runPreflightCommand({
      home,
      vaultPath,
      provider: 'codex',
      passthroughArgv: ['resume', 'cold'],
      json: true,
      compression: copyCompression,
    });

    expect(JSON.parse(stdoutWrites.join(''))).toMatchObject({
      command: 'preflight',
      provider: 'codex',
      restoreOnLaunchEnabled: true,
      sessionIds: ['cold'],
    });
    await expect(readFile(originalPath, 'utf8')).resolves.toBe(sessionJsonl);
    await rm(home, { recursive: true, force: true });
  });
});

describe('vault folder of the lifecycle commands', () => {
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

  it('lifecycle status names the default folder before setup and the saved one after it', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-vault-status-'));
    const savedVaultPath = join(home, 'external-drive', 'vault');

    await runLifecycleCommand({ action: 'status', json: true, home });
    const statusBeforeSetup: unknown = JSON.parse(stdoutWrites.join(''));

    stdoutWrites.length = 0;
    await writeSetupSettings({ home, config: createSettings(savedVaultPath, false) });
    await runLifecycleCommand({ action: 'status', json: true, home });
    const statusAfterSetup: unknown = JSON.parse(stdoutWrites.join(''));

    expect(statusBeforeSetup).toMatchObject({ vaultPath: join(home, '.agent-session-pack') });
    expect(statusAfterSetup).toMatchObject({ vaultPath: savedVaultPath });
    await rm(home, { recursive: true, force: true });
  });

  it('preflight restores from the saved folder, and logs only sessions that are ready to use', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-vault-preflight-'));
    const savedVaultPath = join(home, 'external-drive', 'vault');
    const session = await writeArchivedCodexStub(home, savedVaultPath);
    await writeSetupSettings({ home, config: createSettings(savedVaultPath, false) });
    const preflightFlags = {
      home,
      provider: 'codex',
      passthroughArgv: ['resume', 'cold'],
      json: true,
      compression: copyCompression,
    };

    await runPreflightCommand(preflightFlags);
    await expect(readFile(session.filePath, 'utf8')).resolves.toBe(session.sessionJsonl);

    await runPreflightCommand(preflightFlags);
    await writeFile(session.filePath, '{"type":"user","text":"changed after the restore"}\n');
    await runPreflightCommand(preflightFlags);

    const accessLog = await readFile(createAccessLogPath(savedVaultPath), 'utf8');
    expect(accessLog.trim().split('\n')).toHaveLength(2);
    await rm(home, { recursive: true, force: true });
  });

  it('a vault folder given to preflight wins over the saved one', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-vault-flag-'));
    const givenVaultPath = join(home, 'given-vault');
    const session = await writeArchivedCodexStub(home, givenVaultPath);
    await writeSetupSettings({
      home,
      config: createSettings(join(home, 'saved-vault'), false),
    });

    await runPreflightCommand({
      home,
      vaultPath: givenVaultPath,
      provider: 'codex',
      passthroughArgv: ['resume', 'cold'],
      json: true,
      compression: copyCompression,
    });

    await expect(readFile(session.filePath, 'utf8')).resolves.toBe(session.sessionJsonl);
    await rm(home, { recursive: true, force: true });
  });

  it('maintain packs into the saved folder', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-vault-maintain-'));
    const savedVaultPath = join(home, 'external-drive', 'vault');
    await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
      fileName: 'cold.jsonl',
      sessionJsonl: '{"type":"user","text":"maintain"}\n',
      modifiedAt: coldModifiedAtPackColdSessionsOnClose,
    });
    await writeSetupSettings({ home, config: createSettings(savedVaultPath, false) });

    await runMaintainCommand({
      home,
      apply: true,
      confirmed: true,
      dryRun: undefined,
      json: true,
      yes: true,
      now: nowPackColdSessionsOnClose,
      compression: copyCompression,
    });

    await expect(listVaultSessionManifests(savedVaultPath)).resolves.toHaveLength(1);
    await rm(home, { recursive: true, force: true });
  });

  it('maintain packs only the chosen agent, or every agent when none is chosen', async function packsChosenAgent() {
    const home = await mkdtemp(join(tmpdir(), 'asp-maintain-agent-'));
    const vaultPath = join(home, 'vault');
    await writeColdSession({
      home,
      relativeDir: join('.codex', 'sessions', '2026', '06', '01'),
      fileName: 'codex-cold.jsonl',
      sessionJsonl: '{"type":"user","text":"codex"}\n',
      modifiedAt: coldModifiedAtPackColdSessionsOnClose,
    });
    await writeColdSession({
      home,
      relativeDir: join('.claude', 'projects', 'shop'),
      fileName: 'claude-cold.jsonl',
      sessionJsonl: '{"type":"user","text":"claude"}\n',
      modifiedAt: coldModifiedAtPackColdSessionsOnClose,
    });
    await writeSetupSettings({ home, config: createSettings(vaultPath, false) });
    const maintainFlags = {
      home,
      apply: true,
      confirmed: true,
      dryRun: undefined,
      json: true,
      yes: true,
      now: nowPackColdSessionsOnClose,
      compression: copyCompression,
    };

    await runMaintainCommand({ ...maintainFlags, provider: 'cursor' });
    const packedForBackupOnlyAgent = await listVaultSessionManifests(vaultPath);

    await runMaintainCommand({ ...maintainFlags, provider: 'codex' });
    const packedForCodex = await listVaultSessionManifests(vaultPath);

    await runMaintainCommand(maintainFlags);
    const packedForEveryAgent = await listVaultSessionManifests(vaultPath);

    const packedProviders = packedForEveryAgent.map(function readProvider(manifest) {
      return manifest.provider;
    });

    expect(packedForBackupOnlyAgent).toEqual([]);
    expect(packedForCodex).toHaveLength(1);
    expect(packedForCodex[0]?.provider).toBe('codex');
    expect(packedProviders).toHaveLength(2);
    expect(packedProviders).toEqual(expect.arrayContaining(['claude', 'codex']));
    await rm(home, { recursive: true, force: true });
  });

  it('watch restores from the saved folder when the program opens a session', async () => {
    const home = await mkdtemp(join(tmpdir(), 'asp-vault-watch-'));
    const savedVaultPath = join(home, 'external-drive', 'vault');
    const session = await writeArchivedCodexStub(home, savedVaultPath);
    await writeSetupSettings({ home, config: createSettings(savedVaultPath, false) });

    // Writing the same stub again is how a program opening the session looks to watch.
    const openSessionScript = `
      const fs = require('node:fs');
      const sessionPath = process.argv[1];
      setTimeout(function openSession() {
        fs.writeFileSync(sessionPath, fs.readFileSync(sessionPath));
      }, 300);
      setTimeout(process.exit, 1200);
    `;

    await runWatchCommand({
      execArgv: [process.execPath, '-e', openSessionScript, session.filePath],
      home,
      json: true,
      pollMs: '100',
      provider: 'codex',
      compression: copyCompression,
    });

    await expect(readFile(session.filePath, 'utf8')).resolves.toBe(session.sessionJsonl);
    await rm(home, { recursive: true, force: true });
  });
});

const execFileAsync = promisify(execFile);

describe('wrapper script quoting', () => {
  const trickyWord = `it's "quoted" $(touch pwned) \`echo hi\` $HOME`;

  it('quotes a word so bash reads it back unchanged', async () => {
    const printed = await execFileAsync('bash', ['-c', `printf '%s' ${quoteForBash(trickyWord)}`]);

    expect(printed.stdout).toBe(trickyWord);
  });

  it('keeps wrapper paths with quotes and shell syntax as plain words', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'agent-session-pack-wrapper-quote-'));
    const wrapperPaths = {
      provider: 'codex',
      cliEntrypoint: join(workspace, `cli ${trickyWord}.js`),
      binPath: join(workspace, "bin's folder"),
      nodePath: join(workspace, 'node $(touch pwned)'),
    };
    const script = createWrapperScript(wrapperPaths);

    function isVariableLine(line: string): boolean {
      return (
        line.startsWith('WRAPPER_DIR=') ||
        line.startsWith('PROVIDER=') ||
        line.startsWith('CLI_ENTRY=') ||
        line.startsWith('NODE_BIN=')
      );
    }

    const filteringWrapperVariableLines = script.split('\n').filter(isVariableLine);
    const printed = await execFileAsync(
      'bash',
      [
        '-c',
        `${filteringWrapperVariableLines.join('\n')}\nprintf '%s\\n' "$WRAPPER_DIR" "$PROVIDER" "$CLI_ENTRY" "$NODE_BIN"`,
      ],
      { cwd: workspace },
    );

    expect(filteringWrapperVariableLines).toHaveLength(4);
    expect(printed.stdout).toBe(
      `${wrapperPaths.binPath}\n${wrapperPaths.provider}\n${wrapperPaths.cliEntrypoint}\n${wrapperPaths.nodePath}\n`,
    );
    await expect(readdir(workspace)).resolves.toEqual([]);
  });
});
