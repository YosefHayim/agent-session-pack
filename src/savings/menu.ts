import {
  type InteractiveCliRequest,
  type PromptAdapter,
  runWithSpinner,
} from '../prompts/adapter.js';
import { findChosenProviders } from '../setup/settings.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { HOME_NOT_SET_CANCEL_MESSAGE, readHomeFolder } from '../shared/home-folder.js';
import { runSavingsCommand } from './command.js';

export async function runSavingsFlow(
  request: InteractiveCliRequest & { readonly prompts: PromptAdapter },
): Promise<CommandExit> {
  const { prompts } = request;
  const home = request.home ?? readHomeFolder();

  if (home == null) {
    prompts.cancel(HOME_NOT_SET_CANCEL_MESSAGE);
    return { exitCode: EXIT_CODES.failed };
  }

  const providers = request.providers ?? (await findChosenProviders(home));
  const savingsExit = await runWithSpinner({
    prompts,
    startMessage: 'Checking savings...',
    stopMessage: 'Savings check complete.',
    task: function checkSavings() {
      return runSavingsCommand({ home, providers });
    },
  });

  prompts.outro('Original sessions touched: no');
  return savingsExit;
}
