import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selectProviders } from '../providers/all.js';
import type { ProviderAdapter } from '../providers/types.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { writeJsonReport } from '../shared/json-output.js';
import { type LocalEvidenceReport, runLocalEvidence } from './evidence.js';
import { createHumanEvidenceReport } from './report.js';

export async function runSavingsCommand(flags: {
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

  // An unknown provider still prints the empty report, then exits as wrong usage.
  let exitCode: number = EXIT_CODES.success;

  if (isProviderUnknown) {
    exitCode = EXIT_CODES.wrongUsage;
  }

  const report = await runEvidenceInTemporaryFolder(home, providers);

  if (flags.json == true) {
    writeJsonReport(report);
    return { exitCode };
  }

  process.stdout.write(`${createHumanEvidenceReport(report)}\n`);
  return { exitCode };
}

// Session copies stay in a private (0700) folder outside the working tree and are removed after the check.
async function runEvidenceInTemporaryFolder(
  home: string,
  providers: ReadonlyArray<ProviderAdapter>,
): Promise<LocalEvidenceReport> {
  const workRoot = await mkdtemp(join(tmpdir(), 'agent-session-pack-evidence-'));

  try {
    return await runLocalEvidence({ home, workRoot, providers });
  } finally {
    await rm(workRoot, { force: true, recursive: true });
  }
}
