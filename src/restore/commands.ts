import { saveSessionAccess } from '../lifecycle/access-log.js';
import { parseOptionalProvider } from '../providers/all.js';
import { findVaultPath, isRestoreOnLaunchEnabled, readSetupSettings } from '../setup/settings.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { writeJsonReport } from '../shared/json-output.js';
import { type CompressionAdapter, createZstdCompression } from '../vault/compression.js';
import type { SelectorMode } from './selector.js';
import {
  type EnsureRestoredReport,
  ensureSessionRestored,
  type RestoreCommandName,
} from './session.js';

interface SharedFlags {
  readonly json: boolean | undefined;
  readonly provider: string | undefined;
  readonly compression?: CompressionAdapter | undefined;
  readonly home?: string | undefined;
  readonly vaultPath?: string | undefined;
}

interface RestoreFlags extends SharedFlags {
  readonly selector: string | undefined;
  readonly to: string | undefined;
}

export async function runRestoreCommand(flags: RestoreFlags): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  const selector = flags.selector?.trim();

  if (selector == null || selector.length == 0) {
    process.stderr.write('Missing selector. Use agent-session-pack restore <selector>.\n');
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  if (flags.to != null && flags.to != 'original') {
    process.stderr.write(
      'Only --to original is supported. Custom restore destinations are not available yet.\n',
    );
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const report = await restoreSelectedSession({
    command: 'restore',
    flags,
    home,
    selector,
    selectorMatch: 'fuzzy',
    requireLifecycleEnabled: false,
  });

  if (report == null) {
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  writeRestoreReport(report, flags.json == true);
  return { exitCode: pickExitCode(report) };
}

interface EnsureRestoredFlags extends SharedFlags {
  readonly session: string | undefined;
}

export async function runEnsureRestoredCommand(flags: EnsureRestoredFlags): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  const selector = flags.session?.trim();

  if (selector == null || selector.length == 0) {
    process.stderr.write(
      'Missing session selector. Use agent-session-pack ensure-restored [--provider codex] <session>.\n',
    );
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const report = await restoreSelectedSession({
    command: 'ensure-restored',
    flags,
    home,
    selector,
    selectorMatch: 'exact',
    requireLifecycleEnabled: true,
  });

  if (report == null) {
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  writeRestoreReport(report, flags.json == true);
  return { exitCode: pickExitCode(report) };
}

interface OpenFlags extends SharedFlags {
  readonly session: string | undefined;
  readonly now?: Date | undefined;
}

export async function runOpenCommand(flags: OpenFlags): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  const selector = flags.session?.trim();

  if (selector == null || selector.length == 0) {
    process.stderr.write(
      'Missing session. Use agent-session-pack open [--provider codex] <session>.\n',
    );
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  // Opening a session restores it even when lifecycle is off. The wrappers use preflight and
  // ensure-restored, which do check that lifecycle is on.
  const report = await restoreSelectedSession({
    command: 'open',
    flags,
    home,
    selector,
    selectorMatch: 'fuzzy',
    requireLifecycleEnabled: false,
  });

  if (report == null) {
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  if (isSessionUsable(report) && report.provider != null && report.sessionId != null) {
    await saveSessionAccess({
      vaultPath: flags.vaultPath ?? (await findVaultPath(home)),
      provider: report.provider,
      sessionId: report.sessionId,
      accessedAt: flags.now ?? new Date(),
    });
  }

  writeRestoreReport(report, flags.json == true);
  return { exitCode: pickExitCode(report) };
}

interface SelectedSessionRequest {
  readonly command: RestoreCommandName;
  readonly flags: SharedFlags;
  readonly home: string;
  readonly selector: string;
  readonly selectorMatch: SelectorMode;
  readonly requireLifecycleEnabled: boolean;
}

// Returns null after explaining the problem when --provider names an unknown agent.
async function restoreSelectedSession(
  request: SelectedSessionRequest,
): Promise<EnsureRestoredReport | null> {
  const { command, flags, home, selector, selectorMatch, requireLifecycleEnabled } = request;
  const provider = parseOptionalProvider(flags.provider);

  if (flags.provider != null && provider == null) {
    process.stderr.write(`Unknown provider: ${flags.provider}\n`);
    return null;
  }

  const setupSettings = await readSetupSettings(home);

  return ensureSessionRestored({
    command,
    home,
    vaultPath: flags.vaultPath ?? (await findVaultPath(home)),
    selector,
    selectorMatch,
    provider,
    compression: flags.compression ?? createZstdCompression(),
    restoreOnLaunchEnabled: isRestoreOnLaunchEnabled(setupSettings),
    requireLifecycleEnabled,
  });
}

function isSessionUsable(report: EnsureRestoredReport): boolean {
  return report.status == 'restored' || report.status == 'already-present';
}

function writeRestoreReport(report: EnsureRestoredReport, isJsonRequested: boolean): void {
  if (isJsonRequested) {
    writeJsonReport(report);
    return;
  }

  const lines = [`${report.command}: ${report.status}`];

  if (report.provider != null) {
    lines.push(`provider: ${report.provider}`);
  }

  if (report.sessionId != null) {
    lines.push(`session: ${report.sessionId}`);
  }

  if (report.originalPath != null) {
    lines.push(`originalPath: ${report.originalPath}`);
  }

  if (report.reason != null) {
    lines.push(`reason: ${report.reason}`);
  }

  if (report.command == 'ensure-restored') {
    lines.push(`restoreOnLaunchEnabled: ${report.restoreOnLaunchEnabled}`);
  }

  process.stdout.write(`${lines.join('\n')}\n`);
}

function pickExitCode(report: EnsureRestoredReport): number {
  if (isSessionUsable(report)) {
    return EXIT_CODES.success;
  }

  if (report.status == 'lifecycle-disabled') {
    return EXIT_CODES.failed;
  }

  return EXIT_CODES.wrongUsage;
}
