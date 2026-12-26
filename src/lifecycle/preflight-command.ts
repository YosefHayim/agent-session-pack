import { type ProviderId, readProviderId } from '../providers/types.js';
import { type EnsureRestoredReport, ensureSessionRestored } from '../restore/session.js';
import { isRestoreOnLaunchEnabled, readSetupSettings } from '../setup/settings.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { writeJsonReport } from '../shared/json-output.js';
import { type CompressionAdapter, createZstdCompression } from '../vault/compression.js';
import { createDefaultVaultPath } from '../vault/paths.js';
import { saveSessionAccess } from './access-log.js';
import { extractSessionIdsFromArgv } from './session-arguments.js';

interface PreflightFlags {
  readonly json: boolean | undefined;
  readonly provider: string | undefined;
  readonly passthroughArgv: ReadonlyArray<string>;
  readonly compression?: CompressionAdapter | undefined;
  readonly home?: string | undefined;
  readonly now?: Date | undefined;
  readonly vaultPath?: string | undefined;
}

export async function runPreflightCommand(flags: PreflightFlags): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  if (flags.provider == null) {
    process.stderr.write('Missing provider. Use agent-session-pack preflight --provider <id>.\n');
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const provider = readProviderId(flags.provider);

  if (provider == null) {
    process.stderr.write(`Unknown provider: ${flags.provider}\n`);
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const setupSettings = await readSetupSettings(home);
  const sessionIds = extractSessionIdsFromArgv(flags.passthroughArgv);
  const isJsonRequested = flags.json == true;

  if (!isRestoreOnLaunchEnabled(setupSettings)) {
    writePreflightReport(
      {
        command: 'preflight',
        provider,
        restoreOnLaunchEnabled: false,
        sessionIds,
        restores: [],
        reason: 'lifecycle disabled; no auto-restore',
      },
      isJsonRequested,
    );
    return { exitCode: EXIT_CODES.success };
  }

  if (sessionIds.length == 0) {
    writePreflightReport(
      {
        command: 'preflight',
        provider,
        restoreOnLaunchEnabled: true,
        sessionIds: [],
        restores: [],
        reason: 'no session ids found in argv',
      },
      isJsonRequested,
    );
    return { exitCode: EXIT_CODES.success };
  }

  const restores = await restoreNamedSessions({
    home,
    vaultPath: flags.vaultPath ?? setupSettings?.vaultPath ?? createDefaultVaultPath(home),
    provider,
    sessionIds,
    compression: flags.compression ?? createZstdCompression(),
    now: flags.now ?? new Date(),
  });

  writePreflightReport(
    {
      command: 'preflight',
      provider,
      restoreOnLaunchEnabled: true,
      sessionIds,
      restores,
      reason: undefined,
    },
    isJsonRequested,
  );
  return { exitCode: EXIT_CODES.success };
}

interface NamedSessionsRequest {
  readonly home: string;
  readonly vaultPath: string;
  readonly provider: ProviderId;
  readonly sessionIds: ReadonlyArray<string>;
  readonly compression: CompressionAdapter;
  readonly now: Date;
}

// Each restored or already present session is also logged as accessed.
async function restoreNamedSessions(request: NamedSessionsRequest) {
  const { home, vaultPath, provider, compression, now } = request;
  const restores: EnsureRestoredReport[] = [];

  for (const sessionId of request.sessionIds) {
    const report = await ensureSessionRestored({
      command: 'ensure-restored',
      home,
      vaultPath,
      selector: sessionId,
      selectorMatch: 'exact',
      provider,
      compression,
      restoreOnLaunchEnabled: true,
      requireLifecycleEnabled: true,
    });

    restores.push(report);

    const isSessionUsable = report.status == 'restored' || report.status == 'already-present';

    if (isSessionUsable && report.sessionId != null) {
      await saveSessionAccess({
        vaultPath,
        provider,
        sessionId: report.sessionId,
        accessedAt: now,
      });
    }
  }

  return restores;
}

interface PreflightReport {
  readonly command: 'preflight';
  readonly provider: ProviderId;
  readonly restoreOnLaunchEnabled: boolean;
  readonly sessionIds: ReadonlyArray<string>;
  readonly restores: ReadonlyArray<EnsureRestoredReport>;
  readonly reason: string | undefined;
}

function writePreflightReport(report: PreflightReport, isJsonRequested: boolean): void {
  if (isJsonRequested) {
    writeJsonReport(report);
    return;
  }

  let sessionIdList = report.sessionIds.join(', ');

  if (sessionIdList == '') {
    sessionIdList = '(none)';
  }

  const lines = [
    `preflight: ${report.provider}`,
    `restoreOnLaunchEnabled: ${report.restoreOnLaunchEnabled}`,
    `sessionIds: ${sessionIdList}`,
  ];

  if (report.reason != null) {
    lines.push(`reason: ${report.reason}`);
  }

  for (const restore of report.restores) {
    lines.push(describeRestore(restore));
  }

  process.stdout.write(`${lines.join('\n')}\n`);
}

function describeRestore(restore: EnsureRestoredReport): string {
  const restoreLine = `- ${restore.sessionId ?? '?'}: ${restore.status}`;

  if (restore.reason == null) {
    return restoreLine;
  }

  return `${restoreLine} (${restore.reason})`;
}
