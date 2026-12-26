import { checkColdAge, DEFAULT_COLD_AFTER } from '../pack/duration.js';
import { packProviderSessions } from '../pack/pack-all-providers.js';
import { createHumanPackReport } from '../pack/report.js';
import { selectProviders } from '../providers/all.js';
import { isRestoreOnLaunchEnabled, pickVaultPath, readSetupSettings } from '../setup/settings.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { writeJsonReport } from '../shared/json-output.js';
import { type CompressionAdapter, createZstdCompression } from '../vault/compression.js';

interface MaintainFlags {
  readonly apply: boolean | undefined;
  readonly confirmed?: boolean | undefined;
  readonly dryRun: boolean | undefined;
  readonly json: boolean | undefined;
  readonly provider?: string | undefined;
  readonly yes: boolean | undefined;
  readonly compression?: CompressionAdapter | undefined;
  readonly home?: string | undefined;
  readonly now?: Date | undefined;
  readonly vaultPath?: string | undefined;
}

export async function runMaintainCommand(flags: MaintainFlags): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  const setupSettings = await readSetupSettings(home);

  if (!isRestoreOnLaunchEnabled(setupSettings)) {
    process.stderr.write(
      'Lifecycle is disabled. Run `agent-session-pack lifecycle enable` for continuous maintain, or use `pack` directly.\n',
    );
    return { exitCode: EXIT_CODES.failed };
  }

  const isApplyRequested = flags.apply == true;

  if (isApplyRequested && flags.confirmed != true) {
    process.stderr.write(
      'Cancelled. Re-run with --apply and confirm with y (or --yes) to pack cold sessions.\n',
    );
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const olderThan = setupSettings?.coldAfter ?? DEFAULT_COLD_AFTER;
  const coldAgeCheck = checkColdAge(olderThan.trim().toLowerCase(), isApplyRequested);

  if (coldAgeCheck.refusal != null) {
    process.stderr.write(`${coldAgeCheck.refusal} Fix coldAfter in the setup config.\n`);
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const { providers, isProviderUnknown } = selectProviders(flags.provider);

  if (isProviderUnknown) {
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const vaultPath = flags.vaultPath ?? pickVaultPath(home, setupSettings);
  const archiveProviders = providers.filter(function isArchiveProvider(provider) {
    return provider.mode == 'archive';
  });

  const packReport = await packProviderSessions({
    home,
    vaultPath,
    providers: archiveProviders,
    olderThan,
    olderThanMs: coldAgeCheck.olderThanMs,
    now: flags.now ?? new Date(),
    apply: isApplyRequested,
    compression: flags.compression ?? createZstdCompression(),
  });

  if (flags.json == true) {
    writeJsonReport({
      command: 'maintain',
      lifecycleEnabled: true,
      olderThan,
      pack: packReport,
    });
    return { exitCode: EXIT_CODES.success };
  }

  let packMode = 'dry-run';

  if (isApplyRequested) {
    packMode = 'apply';
  }

  const heading = `maintain: cold pack (${packMode}) olderThan=${olderThan}`;
  const humanPackReport = createHumanPackReport(packReport, { olderThan });

  process.stdout.write([heading, humanPackReport].join('\n'));
  return { exitCode: EXIT_CODES.success };
}
