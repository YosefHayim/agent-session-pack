import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { parseOptionalProvider } from '../providers/all.js';
import { readSetupSettings } from '../setup/settings.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { type CompressionAdapter, createZstdCompression } from '../vault/compression.js';
import { createDefaultVaultPath } from '../vault/paths.js';
import { packColdSessionsOnClose } from './close-pack.js';
import {
  DEFAULT_POLL_INTERVAL_MS,
  type SessionWatchEvent,
  watchSessionStubs,
} from './stub-watch.js';

const SHORTEST_POLL_INTERVAL_MS = 100;
// Shells report a program stopped by a signal as 128 plus the signal number.
const SIGNAL_EXIT_CODE_BASE = 128;

interface WatchFlags {
  readonly provider: string | undefined;
  readonly json: boolean | undefined;
  readonly pollMs: string | undefined;
  readonly execArgv: ReadonlyArray<string>;
  readonly compression?: CompressionAdapter | undefined;
  readonly home?: string | undefined;
  readonly vaultPath?: string | undefined;
}

interface WatchProgress {
  isStopRequested: boolean;
  hasProgramFailedToStart: boolean;
  programExitCode: number | null;
}

export async function runWatchCommand(flags: WatchFlags): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  const provider = parseOptionalProvider(flags.provider);

  if (flags.provider != null && provider == null) {
    process.stderr.write(`Unknown provider: ${flags.provider}\n`);
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const setupSettings = await readSetupSettings(home);
  const vaultPath = flags.vaultPath ?? setupSettings?.vaultPath ?? createDefaultVaultPath(home);
  const compression = flags.compression ?? createZstdCompression();
  const isJsonRequested = flags.json == true;
  const progress: WatchProgress = {
    isStopRequested: false,
    hasProgramFailedToStart: false,
    programExitCode: null,
  };

  // Watch runs even when restore on launch is off; wrappers enable lifecycle first.
  const [program, ...programArguments] = flags.execArgv;

  if (program != null) {
    startWatchedProgram([program, ...programArguments], progress);
  } else {
    stopOnSignals(progress);
  }

  if (!isJsonRequested && program == null) {
    writeMonitoringNotice(vaultPath, provider);
  }

  await watchSessionStubs({
    home,
    vaultPath,
    provider,
    compression,
    pollIntervalMs: parsePollMs(flags.pollMs),
    shouldStop: function isWatchStopped() {
      return progress.isStopRequested;
    },
    onEvent: function writeEvent(event) {
      writeWatchEvent(event, isJsonRequested);
    },
  });

  if (progress.hasProgramFailedToStart) {
    return { exitCode: EXIT_CODES.failed };
  }

  if (progress.programExitCode == null) {
    return { exitCode: EXIT_CODES.success };
  }

  await packColdSessionsOnClose({
    home,
    provider: provider ?? null,
    settings: setupSettings,
    now: new Date(),
    compression,
  });

  return { exitCode: progress.programExitCode };
}

function startWatchedProgram(commandLine: [string, ...string[]], progress: WatchProgress): void {
  const [program, ...programArguments] = commandLine;
  const child = spawn(program, programArguments, { stdio: 'inherit', env: process.env });

  child.on('exit', function recordProgramExit(code, signal) {
    progress.programExitCode = code;

    if (signal != null) {
      progress.programExitCode = SIGNAL_EXIT_CODE_BASE + constants.signals[signal];
    }

    progress.isStopRequested = true;
  });

  child.on('error', function reportProgramStartFailure(error) {
    process.stderr.write(`Could not start ${program}: ${error.message}\n`);
    progress.hasProgramFailedToStart = true;
    progress.isStopRequested = true;
  });
}

function stopOnSignals(progress: WatchProgress): void {
  function requestWatchStop(): void {
    progress.isStopRequested = true;
  }

  process.once('SIGINT', requestWatchStop);
  process.once('SIGTERM', requestWatchStop);
}

function writeMonitoringNotice(vaultPath: string, provider: string | undefined): void {
  let providerNote = '';

  if (provider != null) {
    providerNote = ` for ${provider}`;
  }

  process.stderr.write(
    `watch: monitoring stubs under vault ${vaultPath}${providerNote} (Ctrl+C to stop)\n`,
  );
}

function writeWatchEvent(event: SessionWatchEvent, isJsonRequested: boolean): void {
  if (isJsonRequested) {
    const eventReport = { command: 'watch', ...event };

    process.stdout.write(`${JSON.stringify(eventReport)}\n`);
    return;
  }

  process.stderr.write(`watch: ${event.provider}/${event.sessionId} → ${event.status}\n`);
}

function parsePollMs(pollMsText: string | undefined): number {
  if (pollMsText == null) {
    return DEFAULT_POLL_INTERVAL_MS;
  }

  const pollMs = Number(pollMsText);

  if (!Number.isFinite(pollMs) || pollMs < SHORTEST_POLL_INTERVAL_MS) {
    return DEFAULT_POLL_INTERVAL_MS;
  }

  return Math.floor(pollMs);
}
