import type { InteractiveCliRequest, PromptAdapter } from '../prompts/adapter.js';
import { allProviders } from '../providers/all.js';
import type { ProviderAdapter } from '../providers/types.js';
import {
  createProviderInventoryTable,
  loadInventoryWithSpinner,
  type ProviderInventoryReport,
} from '../scan/inventory.js';
import { findVaultPath } from '../setup/settings.js';
import { describeBytes } from '../shared/byte-text.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { HOME_NOT_SET_CANCEL_MESSAGE, readHomeFolder } from '../shared/home-folder.js';
import { runPackCommand } from './command.js';
import { DEFAULT_COLD_AFTER, DEFAULT_COLD_AFTER_MS } from './duration.js';

interface MenuPackRun {
  readonly apply: boolean;
  readonly home: string;
  readonly now: Date;
  readonly providers: ReadonlyArray<ProviderAdapter>;
}

export async function runPackFlow(
  request: InteractiveCliRequest & { readonly prompts: PromptAdapter },
): Promise<CommandExit> {
  const home = request.home ?? readHomeFolder();

  if (home == null) {
    request.prompts.cancel(HOME_NOT_SET_CANCEL_MESSAGE);
    return { exitCode: EXIT_CODES.success };
  }

  // The inventory, the preview and the apply step must all look at the same sessions.
  const now = request.now ?? new Date();
  const providers = request.providers ?? allProviders;
  const inventory = await loadInventoryWithSpinner({
    home,
    now,
    olderThanMs: DEFAULT_COLD_AFTER_MS,
    prompts: request.prompts,
    providers,
    startMessage: 'Scanning provider stores...',
    stopMessage: 'Scanned provider stores.',
  });

  request.prompts.note(createProviderInventoryTable(inventory), 'Pack cold sessions');

  const shouldPreview = await request.prompts.confirm({
    message: 'Continue with dry-run preview?',
    initialValue: true,
  });

  // A cancelled prompt answers with a symbol, so it is not true either.
  if (shouldPreview != true) {
    request.prompts.cancel('No files changed.');
    return { exitCode: EXIT_CODES.success };
  }

  const previewExit = await packAllProviders({ apply: false, home, now, providers });

  const vaultPath = await findVaultPath(home);
  const shouldApply = await request.prompts.confirm({
    message: createPackApplyQuestion(inventory, vaultPath),
    initialValue: false,
  });

  if (shouldApply != true) {
    request.prompts.outro('No files changed.');
    return previewExit;
  }

  return packAllProviders({ apply: true, home, now, providers });
}

function packAllProviders(menuRun: MenuPackRun): Promise<CommandExit> {
  return runPackCommand({
    allProviders: true,
    apply: menuRun.apply,
    dryRun: !menuRun.apply,
    json: false,
    olderThan: DEFAULT_COLD_AFTER,
    provider: undefined,
    yes: menuRun.apply,
    confirmed: menuRun.apply,
    home: menuRun.home,
    now: menuRun.now,
    providers: menuRun.providers,
  });
}

function createPackApplyQuestion(inventory: ProviderInventoryReport, vaultPath: string): string {
  let candidateSessions = 0;
  let candidateBytes = 0;
  const coldProviderIds: string[] = [];

  for (const row of inventory.rows) {
    candidateSessions += row.coldSessions;
    candidateBytes += row.candidateBytes;

    if (row.coldSessions > 0) {
      coldProviderIds.push(row.provider);
    }
  }

  let providerNames = coldProviderIds.join(', ');

  if (providerNames == '') {
    providerNames = 'no providers';
  }

  return [
    'Apply pack now?',
    '',
    `This will archive ${candidateSessions} cold sessions from ${providerNames} into:`,
    vaultPath,
    '',
    `Candidate size: ${describeBytes(candidateBytes)}`,
    'Original files are removed only after archive write, restore verification, and manifest write.',
  ].join('\n');
}
