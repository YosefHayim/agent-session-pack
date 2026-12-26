import { runPackFlow } from '../pack/menu.js';
import {
  type InteractiveCliRequest,
  type PromptOption,
  runWithSpinner,
} from '../prompts/adapter.js';
import { terminalPromptAdapter } from '../prompts/terminal.js';
import { runRestoreFlow } from '../restore/unpack-command.js';
import { runSavingsCommand } from '../savings/command.js';
import { runReviewSessions } from '../scan/review-menu.js';
import { runFirstSetup } from '../setup/first-setup.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { runDoctorCommand } from './doctor.js';

type MainMenuAction = 'doctor' | 'exit' | 'pack' | 'restore' | 'review' | 'savings' | 'setup';

interface InteractiveCliDetectionRequest {
  readonly argv: ReadonlyArray<string>;
  readonly stdinIsTty: boolean;
  readonly stdoutIsTty: boolean;
}

export function canRunInteractiveCli(request: InteractiveCliDetectionRequest): boolean {
  // argv always starts with the Node path and the script path.
  const hasNoArguments = request.argv.length <= 2;

  return request.stdinIsTty && request.stdoutIsTty && hasNoArguments;
}

export async function runInteractiveCli(request: InteractiveCliRequest = {}): Promise<CommandExit> {
  const prompts = request.prompts ?? terminalPromptAdapter;
  prompts.intro('Agent Session Pack');
  prompts.note(
    [
      'Compress old local AI-agent sessions without breaking resume.',
      '',
      'How it works:',
      '  1. Scans provider stores read-only',
      '  2. Proves savings on copied files first',
      '  3. Packs only cold sessions into ~/.agent-session-pack',
      '  4. Verifies byte-exact restore',
      '  5. Removes originals only after verification',
      '',
      'No daemon. No background deletion. Cursor and Devin stay backup-only for now. Grok/Kimi pack whole session directories.',
    ].join('\n'),
  );

  const action = await prompts.select({
    message: 'What do you want to do?',
    options: createMainMenuChoices(),
  });

  if (prompts.isCancel(action)) {
    prompts.outro('No files changed.');
    return { exitCode: EXIT_CODES.success };
  }

  switch (action) {
    case 'setup':
      await runFirstSetup({ ...request, prompts, showIntro: false });
      return { exitCode: EXIT_CODES.success };
    case 'savings': {
      const savingsExit = await runWithSpinner({
        prompts,
        startMessage: 'Checking savings...',
        stopMessage: 'Savings check complete.',
        task: function checkSavings() {
          return runSavingsCommand({});
        },
      });

      prompts.outro('Original sessions touched: no');
      return savingsExit;
    }
    case 'review':
      return runReviewSessions({ ...request, prompts });
    case 'pack':
      return runPackFlow({ ...request, prompts });
    case 'restore':
      return runRestoreFlow({ ...request, prompts });
    case 'doctor':
      return runDoctorCommand({});
    case 'exit':
      prompts.outro('No files changed.');
      return { exitCode: EXIT_CODES.success };
  }
}

export function createMainMenuChoices(): ReadonlyArray<PromptOption<MainMenuAction>> {
  return [
    {
      value: 'setup',
      label: 'First setup',
      hint: 'choose providers, vault path, cold threshold, and safety defaults',
    },
    {
      value: 'savings',
      label: 'Check savings',
      hint: 'copy-only proof; shows what you could save without touching sessions',
    },
    {
      value: 'review',
      label: 'Review sessions',
      hint: 'scan all providers; show dates, paths, size, cold/active status',
    },
    {
      value: 'pack',
      label: 'Pack cold sessions',
      hint: 'dry-run first; apply only after verified archive + confirmation',
    },
    {
      value: 'restore',
      label: 'Restore sessions',
      hint: 'unpack archived sessions back to native provider paths',
    },
    {
      value: 'doctor',
      label: 'Doctor',
      hint: 'check zstd, sqlite, provider roots, vault health, and config',
    },
    {
      value: 'exit',
      label: 'Exit',
      hint: 'leave without changing files',
    },
  ];
}
