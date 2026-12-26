import { DEFAULT_COLD_AFTER_MS } from '../pack/duration.js';
import type { InteractiveCliRequest, PromptAdapter } from '../prompts/adapter.js';
import { terminalPromptAdapter } from '../prompts/terminal.js';
import { allProviders } from '../providers/all.js';
import type { ProviderAdapter, ProviderId } from '../providers/types.js';
import {
  createProviderInventoryTable,
  loadInventoryWithSpinner,
  type ProviderInventoryReport,
} from '../scan/inventory.js';
import { HOME_NOT_SET_CANCEL_MESSAGE, readHomeFolder } from '../shared/home-folder.js';
import { readSetupSettings, type SetupSettings, writeSetupSettings } from './settings.js';
import { askColdThreshold, askProviderSelection, askVaultPath } from './setup-questions.js';

interface FirstSetupRequest extends InteractiveCliRequest {
  readonly showIntro?: boolean;
}

export async function runFirstSetup(
  request: FirstSetupRequest = {},
): Promise<'cancelled' | 'saved'> {
  const prompts = request.prompts ?? terminalPromptAdapter;
  const home = request.home ?? readHomeFolder();

  if (home == null) {
    prompts.cancel(HOME_NOT_SET_CANCEL_MESSAGE);
    return 'cancelled';
  }

  if (request.showIntro != false) {
    prompts.intro('Agent Session Pack setup');
  }

  prompts.note(
    [
      'This setup writes Agent Session Pack config only.',
      'It does not pack, delete, or restore session files.',
    ].join('\n'),
  );

  const providers = request.providers ?? allProviders;
  const now = request.now ?? new Date();
  const olderThanMs = request.olderThanMs ?? DEFAULT_COLD_AFTER_MS;

  const inventory = await loadInventoryWithSpinner({
    home,
    now,
    olderThanMs,
    prompts,
    providers,
    startMessage: 'Scanning provider stores...',
    stopMessage: 'Scanned provider stores.',
  });

  prompts.note(createProviderInventoryTable(inventory), 'Detected providers');

  const answers = await askSetupAnswers({ home, inventory, prompts, providers });

  if (answers == null || !(await confirmSetup(answers, prompts))) {
    prompts.cancel('No files changed.');
    return 'cancelled';
  }

  const timestamp = now.toISOString();
  const earlierSettings = await readEarlierSettings(home);

  await writeSetupSettings({
    home,
    config: {
      // Setup does not ask about lifecycle, so the lifecycle settings stay as they were.
      ...earlierSettings,
      version: 1,
      providers: [...answers.providers],
      vaultPath: answers.vaultPath,
      coldAfter: answers.coldAfter,
      createdAt: earlierSettings?.createdAt ?? timestamp,
      updatedAt: timestamp,
    },
  });

  prompts.outro(createSetupSavedMessage());
  return 'saved';
}

// Running setup again is how a damaged settings file gets repaired, so it must not stop setup.
async function readEarlierSettings(home: string): Promise<SetupSettings | null> {
  try {
    return await readSetupSettings(home);
  } catch {
    return null;
  }
}

interface SetupAnswers {
  readonly providers: ReadonlyArray<ProviderId>;
  readonly coldAfter: string;
  readonly vaultPath: string;
}

// Returns null as soon as the user cancels one of the questions.
async function askSetupAnswers(request: {
  readonly home: string;
  readonly inventory: ProviderInventoryReport;
  readonly prompts: PromptAdapter;
  readonly providers: ReadonlyArray<ProviderAdapter>;
}): Promise<SetupAnswers | null> {
  const { home, inventory, prompts, providers } = request;
  const selectedProviders = await askProviderSelection({ inventory, prompts });

  if (selectedProviders == null) {
    return null;
  }

  const coldAfter = await askColdThreshold(prompts);

  if (coldAfter == null) {
    return null;
  }

  const vaultPath = await askVaultPath({ home, prompts, providers });

  if (vaultPath == null) {
    return null;
  }

  return { providers: selectedProviders, coldAfter, vaultPath };
}

async function confirmSetup(answers: SetupAnswers, prompts: PromptAdapter): Promise<boolean> {
  const summary = [
    `Providers: ${answers.providers.join(', ')}`,
    `Vault: ${answers.vaultPath}`,
    `Cold after: ${answers.coldAfter}`,
    'Safety:',
    '  - dry-run before apply',
    '  - recent sessions guarded',
    '  - restore verified before original removal',
    '  - changed live files never overwritten',
  ].join('\n');

  prompts.note(summary, 'Setup summary');

  const shouldSave = await prompts.confirm({ message: 'Save this setup?', initialValue: true });

  // A cancelled prompt answers with a symbol, so only a real yes saves.
  return shouldSave == true;
}

function createSetupSavedMessage(): string {
  return [
    'Setup saved.',
    '',
    'Next command:',
    '  Local repo:     pnpm dev',
    '  One-off npm:    npx --yes agent-session-pack',
    '  Installed CLI:  agent-session-pack',
    '',
    'Then choose "Check savings" or "Pack cold sessions".',
  ].join('\n');
}
