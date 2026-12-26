import { listDefaultSessionStores, selectProviders } from '../providers/all.js';
import type { ProviderAdapter } from '../providers/types.js';
import { scanStores } from '../scan/stores.js';
import { findVaultPath } from '../setup/settings.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { type CompressionAdapter, createZstdCompression } from '../vault/compression.js';
import { checkColdAge, DEFAULT_COLD_AFTER } from './duration.js';
import { packProviderSessions } from './pack-all-providers.js';
import { createPackPlan } from './plan.js';
import { createHumanPackPlan } from './plan-report.js';
import { createHumanPackReport } from './report.js';

interface PackFlags {
  readonly allProviders: boolean | undefined;
  readonly provider: string | undefined;
  readonly max?: boolean | undefined;
  readonly olderThan: string | undefined;
  readonly dryRun: boolean | undefined;
  readonly apply: boolean | undefined;
  readonly json: boolean | undefined;
  readonly yes: boolean | undefined;
  readonly confirmed?: boolean | undefined;
  readonly compression?: CompressionAdapter | undefined;
  readonly home?: string | undefined;
  readonly now?: Date | undefined;
  readonly providers?: ReadonlyArray<ProviderAdapter> | undefined;
  readonly vaultPath?: string | undefined;
}

interface CheckedPackRun {
  readonly flags: PackFlags;
  readonly home: string;
  readonly providers: ReadonlyArray<ProviderAdapter>;
  readonly olderThan: string;
  readonly olderThanMs: number;
}

export async function runPackCommand(flags: PackFlags): Promise<CommandExit> {
  if (flags.max == true && flags.apply == true) {
    process.stderr.write('Refusing --max with --apply. Use --max as a dry-run preview only.\n\n');
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  if (flags.apply == true && flags.confirmed != true) {
    process.stderr.write('Cancelled. Re-run with --apply and confirm with y to pack sessions.\n\n');
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  let olderThan = flags.olderThan ?? DEFAULT_COLD_AFTER;

  if (flags.max == true) {
    olderThan = '0h';
  }

  const coldAgeCheck = checkColdAge(olderThan, flags.apply == true);

  if (coldAgeCheck.refusal != null) {
    process.stderr.write(`${coldAgeCheck.refusal}\n`);
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const { providers, isProviderUnknown } = selectProviders(flags.provider, flags.providers);
  const packRun = {
    flags,
    home,
    providers,
    olderThan,
    olderThanMs: coldAgeCheck.olderThanMs,
  };

  if (flags.apply == true || flags.allProviders == true || flags.max == true) {
    await packAndPrintReport(packRun);
  } else {
    await scanAndPrintPlan(packRun);
  }

  if (isProviderUnknown) {
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  return { exitCode: EXIT_CODES.success };
}

async function packAndPrintReport(packRun: CheckedPackRun): Promise<void> {
  const { flags, home, providers, olderThan, olderThanMs } = packRun;
  const report = await packProviderSessions({
    home,
    vaultPath: flags.vaultPath ?? (await findVaultPath(home)),
    providers,
    olderThan,
    olderThanMs,
    now: flags.now ?? new Date(),
    apply: flags.apply == true,
    compression: flags.compression ?? createZstdCompression(),
  });

  if (flags.json == true) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }

  const printout = createHumanPackReport(report, { olderThan });
  process.stdout.write(`${printout}\n`);
}

async function scanAndPrintPlan(packRun: CheckedPackRun): Promise<void> {
  const { flags, home, providers, olderThan, olderThanMs } = packRun;
  const stores = listDefaultSessionStores(providers, home);
  const scan = await scanStores({ providers, stores });
  const plan = createPackPlan({
    now: new Date(),
    olderThan,
    olderThanMs,
    sessions: scan.sessions,
    providers,
  });

  if (flags.json == true) {
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    return;
  }

  const printout = createHumanPackPlan(plan, { olderThan });
  process.stdout.write(`${printout}\n`);
}
