import { listDefaultSessionStores, selectProviders } from '../providers/all.js';
import type { ProviderAdapter } from '../providers/types.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { writeJsonReport } from '../shared/json-output.js';
import { createHumanScan } from './report.js';
import { scanStores } from './stores.js';

export async function runScanCommand(flags: {
  readonly provider?: string;
  readonly json?: boolean;
  readonly home?: string;
  readonly providers?: ReadonlyArray<ProviderAdapter>;
}): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  const { providers, isProviderUnknown } = selectProviders(flags.provider, flags.providers);

  if (isProviderUnknown) {
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const stores = listDefaultSessionStores(providers, home);
  const report = await scanStores({ providers, stores });

  if (flags.json == true) {
    writeJsonReport(report);
    return { exitCode: EXIT_CODES.success };
  }

  console.log(createHumanScan(report));
  return { exitCode: EXIT_CODES.success };
}
