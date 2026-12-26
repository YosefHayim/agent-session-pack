import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runNamedCommand } from './cli/commands.js';
import { runDoctorCommand } from './cli/doctor.js';
import { agentGuide, createHumanAgentGuide, runGuideCommand } from './cli/guide.js';
import { createCommandUsage } from './cli/help.js';
import { readCliInvocation, rewriteCommandFlagAliases } from './cli/invocation.js';
import { canRunInteractiveCli, createMainMenuChoices, runInteractiveCli } from './cli/main-menu.js';
import { readPackageVersion } from './cli/package-version.js';
import { isCliEntrypoint } from './cli.js';
import { runPackFlow } from './pack/menu.js';
import type { PromptAdapter, PromptOption } from './prompts/adapter.js';
import type { ProviderAdapter } from './providers/types.js';
import { runFirstSetup } from './setup/first-setup.js';
import { createSettingsPath, readSetupSettings, writeSetupSettings } from './setup/settings.js';

describe('readCliInvocation', () => {
  it('fills the invocation from known flags', () => {
    const cliRead = readCliInvocation([
      'pack',
      '--provider',
      'codex',
      '--older-than',
      '7d',
      '--dry-run',
      '--all-providers',
      '--max',
      '--apply',
      '--yes',
      '--json',
      '--to',
      'original',
      '--poll-ms',
      '500',
      'session-id',
    ]);

    expect(cliRead).toEqual({
      status: 'ok',
      invocation: {
        commandName: 'pack',
        apply: true,
        yes: true,
        json: true,
        dryRun: true,
        allProviders: true,
        max: true,
        provider: 'codex',
        olderThan: '7d',
        to: 'original',
        pollMs: '500',
        positionals: ['session-id'],
        execArgv: [],
      },
    });
  });

  it('returns bad usage for an unknown flag', () => {
    const cliRead = readCliInvocation(['scan', '--not-a-flag']);

    expect(cliRead.status).toBe('bad-usage');
  });

  it('runs scan when there is no command word', () => {
    const cliRead = readCliInvocation(['--json']);

    expect(cliRead).toMatchObject({
      status: 'ok',
      invocation: { commandName: 'scan', json: true },
    });
  });

  it('returns help that includes the package version', () => {
    const cliRead = readCliInvocation(['--help']);
    const usage = createCommandUsage(null);
    const scanIndex = usage.indexOf('\n  scan');
    const packIndex = usage.indexOf('\n  pack');
    const restoreIndex = usage.indexOf('\n  restore');
    const guideIndex = usage.indexOf('\n  guide');

    expect(cliRead).toEqual({ status: 'help', commandName: null });
    expect(usage).toContain(readPackageVersion());
    expect(scanIndex).toBeGreaterThan(-1);
    expect(scanIndex).toBeLessThan(packIndex);
    expect(packIndex).toBeLessThan(restoreIndex);
    expect(restoreIndex).toBeLessThan(guideIndex);
  });

  it('returns unknown-command for an unknown word', () => {
    const cliRead = readCliInvocation(['no-such-command']);

    expect(cliRead).toEqual({
      status: 'unknown-command',
      commandName: 'no-such-command',
    });
  });

  it('keeps arguments after -- as the program to run', () => {
    const cliRead = readCliInvocation(['watch', '--provider', 'codex', '--', '/bin/app', '--help']);

    expect(cliRead).toMatchObject({
      status: 'ok',
      invocation: {
        commandName: 'watch',
        provider: 'codex',
        execArgv: ['/bin/app', '--help'],
      },
    });
  });
});

describe('rewriteCommandFlagAliases', () => {
  it('rewrites supported command flag aliases into subcommands', () => {
    expect(rewriteCommandFlagAliases(['node', 'main.js', '--check'])).toEqual([
      'node',
      'main.js',
      'check',
    ]);
    expect(rewriteCommandFlagAliases(['node', 'main.js', '--doctor'])).toEqual([
      'node',
      'main.js',
      'doctor',
    ]);
    expect(rewriteCommandFlagAliases(['node', 'main.js', '--scan', '--provider', 'devin'])).toEqual(
      ['node', 'main.js', 'scan', '--provider', 'devin'],
    );
    expect(rewriteCommandFlagAliases(['node', 'main.js', '--savings'])).toEqual([
      'node',
      'main.js',
      'savings',
    ]);
    expect(rewriteCommandFlagAliases(['node', 'main.js', '--guide'])).toEqual([
      'node',
      'main.js',
      'guide',
    ]);
    expect(rewriteCommandFlagAliases(['node', 'main.js', '--unpack', '--all-providers'])).toEqual([
      'node',
      'main.js',
      'unpack',
      '--all-providers',
    ]);
  });

  it('strips a bare -- separator before the first command', () => {
    expect(rewriteCommandFlagAliases(['node', 'main.js', '--', 'doctor'])).toEqual([
      'node',
      'main.js',
      'doctor',
    ]);
  });
});

interface PackageManifest {
  readonly version: string;
}

async function readPackageManifest(): Promise<PackageManifest> {
  const testDirectory = dirname(fileURLToPath(import.meta.url));
  const packagePath = join(testDirectory, '..', 'package.json');
  const packageManifest = JSON.parse(await readFile(packagePath, 'utf8')) as PackageManifest;

  return packageManifest;
}

describe('main command metadata', () => {
  it('uses the package version in CLI help output', async () => {
    const packageManifest = await readPackageManifest();

    expect(createCommandUsage(null)).toContain(packageManifest.version);
  });
});

describe('CLI entrypoint detection', () => {
  it('accepts npm bin symlinks that resolve to the built module path', () => {
    function realpath(path: string): string {
      if (path == '/prefix/bin/agent-session-pack') {
        return '/package/dist/cli/main.js';
      }

      return path;
    }

    expect(
      isCliEntrypoint('/prefix/bin/agent-session-pack', '/package/dist/cli/main.js', realpath),
    ).toBe(true);
  });
});

function createWorkspace(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'agent-session-pack-interactive-'));
}

type RecordingPromptAdapter = PromptAdapter & {
  readonly confirms: unknown[];
  readonly multiselects: Array<{
    readonly message: string;
    readonly options: ReadonlyArray<PromptOption<string>>;
  }>;
  readonly outros: string[];
  readonly selects: Array<{
    readonly message: string;
    readonly options: ReadonlyArray<PromptOption<string>>;
  }>;
  readonly spinnerEvents: string[];
  readonly texts: unknown[];
};

function createPromptAdapter(answers: ReadonlyArray<unknown>): RecordingPromptAdapter {
  const queue = [...answers];
  const adapter: RecordingPromptAdapter = {
    confirms: [],
    multiselects: [],
    outros: [],
    selects: [],
    spinnerEvents: [],
    texts: [],
    cancel: () => undefined,
    confirm: async (question) => {
      adapter.confirms.push(question);
      return queue.shift() as boolean;
    },
    intro: () => undefined,
    isCancel: (answer: unknown): answer is symbol =>
      typeof answer == 'symbol' && answer.description == 'cancel',
    multiselect: async (question) => {
      adapter.multiselects.push(question);
      return queue.shift() as ReadonlyArray<string> as never;
    },
    note: () => undefined,
    outro: (message) => adapter.outros.push(message ?? ''),
    select: async (question) => {
      adapter.selects.push(question);
      return queue.shift() as never;
    },
    spinner: () => ({
      cancel: (message?: string) => adapter.spinnerEvents.push(`cancel:${message ?? ''}`),
      clear: () => adapter.spinnerEvents.push('clear'),
      error: (message?: string) => adapter.spinnerEvents.push(`error:${message ?? ''}`),
      isCancelled: false,
      message: (message?: string) => adapter.spinnerEvents.push(`message:${message ?? ''}`),
      start: (message?: string) => adapter.spinnerEvents.push(`start:${message ?? ''}`),
      stop: (message?: string) => adapter.spinnerEvents.push(`stop:${message ?? ''}`),
    }),
    text: async (question) => {
      adapter.texts.push(question);
      return queue.shift() as string;
    },
  };

  return adapter;
}

function createProvider(root: string): ProviderAdapter {
  return {
    id: 'codex',
    label: 'Codex',
    mode: 'archive',
    defaultRoots: () => [root],
    discover: () =>
      Promise.resolve([
        {
          id: 'codex-session',
          provider: 'codex',
          title: 'Codex session',
          slug: 'codex-session',
          originalPath: join(root, 'session.jsonl'),
          modifiedAt: new Date('2026-06-01T12:00:00.000Z'),
          sizeBytes: 10_000,
          sourceKind: 'file',
        },
      ]),
  };
}

describe('interactive CLI flow', () => {
  it('runs only for bare TTY invocations', () => {
    expect(
      canRunInteractiveCli({
        argv: ['node', 'main.js'],
        stdinIsTty: true,
        stdoutIsTty: true,
      }),
    ).toBe(true);
    expect(
      canRunInteractiveCli({
        argv: ['node', 'main.js', 'scan'],
        stdinIsTty: true,
        stdoutIsTty: true,
      }),
    ).toBe(false);
    expect(
      canRunInteractiveCli({
        argv: ['node', 'main.js'],
        stdinIsTty: false,
        stdoutIsTty: true,
      }),
    ).toBe(false);
  });

  it('renders main menu options with explanatory hints', () => {
    expect(createMainMenuChoices()).toEqual([
      {
        value: 'setup',
        label: 'First setup',
        hint: 'choose providers, vault path, cold threshold, and safety defaults',
      },
      {
        value: 'savings',
        label: 'Check savings',
        hint: 'copy-only proof; shows what you could save without touching sessions',
      },
      {
        value: 'review',
        label: 'Review sessions',
        hint: 'scan all providers; show dates, paths, size, cold/active status',
      },
      {
        value: 'pack',
        label: 'Pack cold sessions',
        hint: 'dry-run first; apply only after verified archive + confirmation',
      },
      {
        value: 'restore',
        label: 'Restore sessions',
        hint: 'unpack archived sessions back to native provider paths',
      },
      {
        value: 'doctor',
        label: 'Doctor',
        hint: 'check zstd, sqlite, provider roots, vault health, and config',
      },
      {
        value: 'exit',
        label: 'Exit',
        hint: 'leave without changing files',
      },
    ]);
  });

  it('uses provider multi-select and spinner-backed scanning during setup', async () => {
    const home = await createWorkspace();
    const root = join(home, '.codex', 'sessions');
    const prompts = createPromptAdapter([['codex'], '7d', 'default', true]);
    await mkdir(root, { recursive: true });

    await runFirstSetup({
      home,
      now: new Date('2026-07-07T00:00:00.000Z'),
      olderThanMs: 7 * 24 * 60 * 60 * 1000,
      prompts,
      providers: [createProvider(root)],
    });

    expect(prompts.spinnerEvents).toContain('start:Scanning provider stores...');
    expect(prompts.spinnerEvents).toContain('stop:Scanned provider stores.');
    expect(prompts.multiselects[0]).toMatchObject({
      message: 'Which providers should Agent Session Pack manage?',
    });
    expect(prompts.multiselects[0]?.options[0]).toMatchObject({
      value: 'codex',
      label: 'codex',
      hint: 'archive old JSONL sessions; restore byte-exact when needed',
    });
    expect(prompts.outros[0]).toContain('Local repo:     pnpm dev');
    expect(prompts.outros[0]).toContain('One-off npm:    npx --yes agent-session-pack');
    expect(prompts.outros[0]).toContain('Installed CLI:  agent-session-pack');
    await expect(
      readFile(join(home, '.agent-session-pack', 'config.json'), 'utf8'),
    ).resolves.toContain('"providers": [');
  });

  it('validates and writes a custom vault path during setup', async () => {
    const home = await createWorkspace();
    const root = join(home, '.codex', 'sessions');
    const vaultPath = join(home, 'session-vault');
    const prompts = createPromptAdapter([['codex'], '7d', 'custom', vaultPath, true]);
    await mkdir(root, { recursive: true });

    await runFirstSetup({
      home,
      now: new Date('2026-07-07T00:00:00.000Z'),
      olderThanMs: 7 * 24 * 60 * 60 * 1000,
      prompts,
      providers: [createProvider(root)],
    });

    await expect(
      readFile(join(home, '.agent-session-pack', 'config.json'), 'utf8'),
    ).resolves.toContain(`"vaultPath": "${vaultPath}"`);
  });

  it('names the vault folder saved in setup before it packs', async () => {
    const home = await createWorkspace();
    const root = join(home, '.codex', 'sessions');
    const vaultPath = join(home, 'session-vault');
    const providers = [createProvider(root)];
    await mkdir(root, { recursive: true });
    await runFirstSetup({
      home,
      prompts: createPromptAdapter([['codex'], '7d', 'custom', vaultPath, true]),
      providers,
    });
    const prompts = createPromptAdapter([true, false]);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await runPackFlow({ home, prompts, providers });

    vi.restoreAllMocks();
    expect(prompts.confirms[1]).toMatchObject({ message: expect.stringContaining(vaultPath) });
  });

  it('keeps the lifecycle settings and first creation date when setup runs again', async () => {
    const home = await createWorkspace();
    const root = join(home, '.codex', 'sessions');
    await mkdir(root, { recursive: true });
    await writeSetupSettings({
      home,
      config: {
        version: 1,
        providers: ['claude'],
        vaultPath: join(home, '.agent-session-pack'),
        coldAfter: '30d',
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: '2026-06-01T00:00:00.000Z',
        restoreOnLaunch: true,
        restoreCacheAfter: '3d',
        packOnAgentExit: true,
      },
    });

    await runFirstSetup({
      home,
      now: new Date('2026-07-07T00:00:00.000Z'),
      prompts: createPromptAdapter([['codex'], '7d', 'default', true]),
      providers: [createProvider(root)],
    });

    await expect(readSetupSettings(home)).resolves.toMatchObject({
      providers: ['codex'],
      coldAfter: '7d',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-07-07T00:00:00.000Z',
      restoreOnLaunch: true,
      restoreCacheAfter: '3d',
      packOnAgentExit: true,
    });
  });

  it('replaces a damaged settings file when setup runs again', async () => {
    const home = await createWorkspace();
    const root = join(home, '.codex', 'sessions');
    await mkdir(root, { recursive: true });
    await mkdir(join(home, '.agent-session-pack'));
    await writeFile(createSettingsPath(home), 'not json');

    await runFirstSetup({
      home,
      prompts: createPromptAdapter([['codex'], '7d', 'default', true]),
      providers: [createProvider(root)],
    });

    await expect(readSetupSettings(home)).resolves.toMatchObject({ providers: ['codex'] });
  });
});

describe('agents chosen in setup', () => {
  const printed: string[] = [];

  beforeEach(async () => {
    printed.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      printed.push(String(chunk));
      return true;
    });
    vi.spyOn(console, 'log').mockImplementation((message) => {
      printed.push(String(message));
    });
    // The menu must use the home folder it was given, so HOME points at an empty one.
    vi.stubEnv('HOME', await createWorkspace());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function createHomeWithCodexAndClaudeSessions(): Promise<string> {
    const home = await createWorkspace();
    const sessionPaths = [
      join(home, '.codex', 'sessions', 'late-fee.jsonl'),
      join(home, '.claude', 'projects', 'shop', 'refund.jsonl'),
    ];
    const coldDate = new Date('2026-06-01T00:00:00.000Z');

    for (const sessionPath of sessionPaths) {
      await mkdir(dirname(sessionPath), { recursive: true });
      await writeFile(sessionPath, '{"type":"user","text":"hello"}\n');
      await utimes(sessionPath, coldDate, coldDate);
    }

    return home;
  }

  it.each(['savings', 'review', 'pack'])(
    'limit what the menu action "%s" touches',
    async (action) => {
      const home = await createHomeWithCodexAndClaudeSessions();
      await writeSetupSettings({
        home,
        config: {
          version: 1,
          providers: ['codex'],
          vaultPath: join(home, '.agent-session-pack'),
          coldAfter: '7d',
          createdAt: '2026-06-01T00:00:00.000Z',
          updatedAt: '2026-06-01T00:00:00.000Z',
        },
      });

      await runInteractiveCli({ home, prompts: createPromptAdapter([action, true, false]) });

      expect(printed.join('')).toContain('codex');
      expect(printed.join('')).not.toContain('claude');
    },
  );

  it.each(['savings', 'review', 'pack'])(
    'are every agent for "%s" before setup',
    async (action) => {
      const home = await createHomeWithCodexAndClaudeSessions();

      await runInteractiveCli({ home, prompts: createPromptAdapter([action, true, false]) });

      expect(printed.join('')).toContain('codex');
      expect(printed.join('')).toContain('claude');
    },
  );
});

describe('runNamedCommand', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not ask a question when pack apply is json', async () => {
    const stderrWrites: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });

    const commandExit = await runNamedCommand({
      commandName: 'pack',
      apply: true,
      yes: false,
      json: true,
      dryRun: false,
      allProviders: false,
      max: false,
      provider: 'codex',
      olderThan: '7d',
      to: undefined,
      pollMs: undefined,
      positionals: [],
      execArgv: [],
    });
    const printout = stderrWrites.join('');

    expect(commandExit.exitCode).toBe(2);
    expect(printout).toContain('Cancelled');
    expect(printout).not.toContain('Continue?');
  });
});

describe('a mistyped agent name', () => {
  const printedOnStdout: string[] = [];
  const printedOnStderr: string[] = [];

  beforeEach(async () => {
    printedOnStdout.length = 0;
    printedOnStderr.length = 0;
    vi.stubEnv('HOME', await createWorkspace());

    vi.spyOn(process.stdout, 'write').mockImplementation(function keepStdout(chunk) {
      printedOnStdout.push(String(chunk));
      return true;
    });

    vi.spyOn(process.stderr, 'write').mockImplementation(function keepStderr(chunk) {
      printedOnStderr.push(String(chunk));
      return true;
    });

    vi.spyOn(console, 'log').mockImplementation(function keepConsoleLine(message) {
      printedOnStdout.push(String(message));
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    'scan --json',
    'list --json',
    'pack --dry-run --json',
    'pack --apply',
    'unpack --json',
    'unpack --apply',
    'restore late-fee --json',
    'open late-fee --json',
    'ensure-restored late-fee --json',
    'savings --json',
    'check',
    'preflight --json',
    'watch --json',
    'maintain --apply',
  ])('stops "%s" before it prints a report or asks to apply', async (commandLine) => {
    const typedArguments = [...commandLine.split(' '), '--provider', 'codx'];
    const cliRead = readCliInvocation(typedArguments);

    if (cliRead.status != 'ok') {
      throw new Error(`Could not read the command line: ${commandLine}`);
    }

    const commandExit = await runNamedCommand(cliRead.invocation);

    expect(commandExit.exitCode).toBe(2);
    expect(printedOnStderr.join('')).toBe('Unknown provider: codx\n');
    expect(printedOnStdout.join('')).toBe('');
  });

  it('says that preflight needs an agent name when none is given', async function asksForAgentName() {
    const cliRead = readCliInvocation(['preflight', '--json']);

    if (cliRead.status != 'ok') {
      throw new Error('Could not read the command line: preflight --json');
    }

    const commandExit = await runNamedCommand(cliRead.invocation);

    expect(commandExit.exitCode).toBe(2);
    expect(printedOnStderr.join('')).toContain('Missing provider.');
    expect(printedOnStdout.join('')).toBe('');
  });
});

describe('--dry-run', () => {
  const printedOnStdout: string[] = [];
  const printedOnStderr: string[] = [];
  let home = '';

  beforeEach(async function useEmptyHome() {
    printedOnStdout.length = 0;
    printedOnStderr.length = 0;
    home = await createWorkspace();
    vi.stubEnv('HOME', home);

    vi.spyOn(process.stdout, 'write').mockImplementation(function keepStdout(chunk) {
      printedOnStdout.push(String(chunk));
      return true;
    });

    vi.spyOn(process.stderr, 'write').mockImplementation(function keepStderr(chunk) {
      printedOnStderr.push(String(chunk));
      return true;
    });
  });

  afterEach(async function removeHome() {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(home, { recursive: true, force: true });
  });

  async function runTypedCommand(commandLine: string) {
    const cliRead = readCliInvocation(commandLine.split(' '));

    if (cliRead.status != 'ok') {
      throw new Error(`Could not read the command line: ${commandLine}`);
    }

    return runNamedCommand(cliRead.invocation);
  }

  it.each([
    'restore late-fee --dry-run',
    'open late-fee --dry-run',
    'ensure-restored late-fee --provider codex --dry-run',
    'preflight --provider codex --dry-run',
    'watch --dry-run',
    'init --dry-run',
    'init --apply --dry-run',
    'lifecycle enable --dry-run',
    'lifecycle ENABLE --dry-run',
    'lifecycle disable --dry-run',
  ])(
    'refuses "%s", because that command has no preview',
    async function refusesPreview(commandLine) {
      const commandExit = await runTypedCommand(commandLine);

      expect(commandExit.exitCode).toBe(2);
      expect(printedOnStderr.join('')).toContain('has no preview');
      expect(printedOnStdout.join('')).toBe('');
      await expect(readdir(home)).resolves.toEqual([]);
    },
  );

  it.each([
    'pack --dry-run --apply --yes',
    'unpack --dry-run --apply --yes',
    'maintain --dry-run --apply --yes',
  ])(
    'refuses "%s", because a preview and a change were both asked for',
    async function refusesBoth(commandLine) {
      const commandExit = await runTypedCommand(commandLine);

      expect(commandExit.exitCode).toBe(2);
      expect(printedOnStderr.join('')).toBe(
        'Choose --dry-run or --apply, not both. Nothing changed.\n',
      );
      expect(printedOnStdout.join('')).toBe('');
      await expect(readdir(home)).resolves.toEqual([]);
    },
  );

  it.each([
    'pack --all-providers --dry-run --json',
    'unpack --dry-run --json',
    'lifecycle status --dry-run --json',
    'list --dry-run --json',
  ])('still answers "%s"', async function answersPreview(commandLine) {
    const commandExit = await runTypedCommand(commandLine);

    expect(commandExit.exitCode).toBe(0);
    expect(printedOnStdout.join('')).not.toBe('');
    await expect(readdir(home)).resolves.toEqual([]);
  });
});

describe('doctor command', () => {
  const writes: string[] = [];

  beforeEach(() => {
    writes.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes stable JSON prerequisite status', async () => {
    await runDoctorCommand({ json: true });

    const printedDocument = JSON.parse(writes.join('')) as {
      readonly sqlite3: { readonly available: boolean; readonly version?: string };
      readonly zstd: { readonly available: boolean; readonly version?: string };
    };

    expect(printedDocument).toHaveProperty('sqlite3');
    expect(printedDocument).toHaveProperty('zstd');
    expect(typeof printedDocument.sqlite3.available).toBe('boolean');
    expect(typeof printedDocument.zstd.available).toBe('boolean');

    if (printedDocument.zstd.available) {
      expect(typeof printedDocument.zstd.version).toBe('string');
    }

    if (printedDocument.sqlite3.available) {
      expect(typeof printedDocument.sqlite3.version).toBe('string');
    }
  });

  it('writes human-readable prerequisite lines', async () => {
    await runDoctorCommand({ json: undefined });

    const printout = writes.join('');
    expect(printout).toMatch(/^zstd: (missing|.+)/m);
    expect(printout).toMatch(/^sqlite3: (missing|.+)/m);
  });
});

describe('guide command', () => {
  const writes: string[] = [];

  beforeEach(() => {
    writes.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes stable JSON guide without prompting', async () => {
    const commandExit = await runGuideCommand({ json: true });

    const printedDocument = JSON.parse(writes.join(''));
    expect(printedDocument).toMatchObject({
      name: 'agent-session-pack',
      mode: 'agent-guide',
      safety: {
        bareCommand: 'human-tty-only',
        machineOutput: '--json',
        applyConfirmation: '--apply --yes',
      },
    });
    expect(commandExit.exitCode).toBe(0);
  });

  it('writes human guide text by default', async () => {
    const commandExit = await runGuideCommand({ json: undefined });

    expect(writes.join('')).toContain('Agent-first quickstart');
    expect(writes.join('')).toContain('Prefer explicit subcommands with --json.');
    expect(commandExit.exitCode).toBe(0);
  });
});

describe('agent guide output', () => {
  it('shows a safe non-interactive command path for coding agents', () => {
    const printout = createHumanAgentGuide();

    expect(printout).toContain('Agent-first quickstart');
    expect(printout).toContain('Prefer explicit subcommands with --json.');
    expect(printout).toContain('npx --yes agent-session-pack check --json');
    expect(printout).toContain(
      'npx --yes agent-session-pack pack --all-providers --older-than 7d --dry-run --json',
    );
    expect(printout).toContain(
      'npx --yes agent-session-pack pack --all-providers --older-than 7d --apply --yes --json',
    );
    expect(printout).toContain(
      'npx --yes agent-session-pack unpack --all-providers --apply --yes --json',
    );
    expect(printout).toContain('npx --yes agent-session-pack lifecycle enable --json');
    expect(printout).toContain(
      'npx --yes agent-session-pack open --provider codex <session-id> --json',
    );
    expect(printout).toContain('npx --yes agent-session-pack maintain --apply --yes --json');
    expect(printout).toContain('npx --yes agent-session-pack pack --max --dry-run --json');
    expect(printout).toContain('Bare agent-session-pack is for human TTY setup.');
  });

  it('names every command that changes files without --apply', function checkWarnings() {
    const guide = JSON.parse(JSON.stringify(agentGuide));
    const printout = createHumanAgentGuide();

    const warnedCommands = guide.safety.changesFilesWithoutApply.map(
      function readCommandName(warning: { command: string }) {
        return warning.command;
      },
    );

    expect(warnedCommands).toEqual([
      'restore',
      'open',
      'ensure-restored',
      'preflight',
      'watch',
      'lifecycle enable',
      'lifecycle disable',
      'init',
    ]);

    for (const commandName of warnedCommands) {
      expect(printout).toContain(`- ${commandName}: `);
    }
  });

  it('formats a stable JSON guide for agents', () => {
    const guide = JSON.parse(JSON.stringify(agentGuide));

    expect(guide).toMatchObject({
      name: 'agent-session-pack',
      mode: 'agent-guide',
      safety: {
        bareCommand: 'human-tty-only',
        defaultMutation: 'restore-and-lifecycle-commands',
        machineOutput: '--json',
      },
    });
    function readStepCommand(step: { command: string }): string {
      return step.command;
    }

    expect(guide.recommendedFlow.map(readStepCommand)).toEqual([
      'npx --yes agent-session-pack check --json',
      'npx --yes agent-session-pack pack --all-providers --older-than 7d --dry-run --json',
      'npx --yes agent-session-pack pack --all-providers --older-than 7d --apply --yes --json',
      'npx --yes agent-session-pack unpack --all-providers --apply --yes --json',
      'npx --yes agent-session-pack lifecycle enable --json',
      'npx --yes agent-session-pack open --provider codex <session-id> --json',
      'npx --yes agent-session-pack maintain --apply --yes --json',
    ]);
    expect(guide.commands.openSession).toContain('open');
    expect(guide.commands.maintain).toContain('maintain');
    expect(guide.commands.lifecycleEnable).toContain('lifecycle enable');
  });
});
