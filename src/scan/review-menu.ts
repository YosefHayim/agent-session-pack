import { DEFAULT_COLD_AFTER_MS } from '../pack/duration.js';
import type { InteractiveCliRequest, PromptAdapter } from '../prompts/adapter.js';
import { allProviders } from '../providers/all.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { HOME_NOT_SET_CANCEL_MESSAGE, readHomeFolder } from '../shared/home-folder.js';
import { createProviderInventoryTable, loadInventoryWithSpinner } from './inventory.js';
import { runScanCommand } from './scan-command.js';

export async function runReviewSessions(
  request: InteractiveCliRequest & { readonly prompts: PromptAdapter },
): Promise<CommandExit> {
  const home = request.home ?? readHomeFolder();

  if (home == null) {
    request.prompts.cancel(HOME_NOT_SET_CANCEL_MESSAGE);
    return { exitCode: EXIT_CODES.success };
  }

  const inventory = await loadInventoryWithSpinner({
    home,
    now: request.now ?? new Date(),
    olderThanMs: request.olderThanMs ?? DEFAULT_COLD_AFTER_MS,
    prompts: request.prompts,
    providers: request.providers ?? allProviders,
    startMessage: 'Scanning provider stores...',
    stopMessage: 'Scanned provider stores.',
  });

  const inventoryTable = createProviderInventoryTable(inventory);
  request.prompts.note(inventoryTable, 'Provider sessions');
  return runScanCommand({});
}
