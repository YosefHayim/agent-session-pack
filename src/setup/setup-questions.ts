import { DEFAULT_COLD_AFTER, parseDurationMs } from '../pack/duration.js';
import type { PromptAdapter, PromptOption } from '../prompts/adapter.js';
import type { ProviderAdapter, ProviderId } from '../providers/types.js';
import type { ProviderInventoryReport } from '../scan/inventory.js';
import { validateVaultPath } from './vault-path.js';

const DEFAULT_VAULT_PATH = '~/.agent-session-pack';

const PROVIDER_ARCHIVE_HINTS: Partial<Record<ProviderId, string>> = {
  codex: 'archive old JSONL sessions; restore byte-exact when needed',
  claude: 'archive old Claude Code project sessions',
  kiro: 'archive old Kiro CLI sessions',
  grok: 'archive old Grok multi-file session directories',
  kimi: 'archive old Kimi Code multi-file sessions',
  opencode: 'archive old OpenCode local sessions when present',
  gemini: 'archive old Gemini CLI sessions when present',
};

// Returns null when the user cancels.
export async function askProviderSelection(request: {
  readonly inventory: ProviderInventoryReport;
  readonly prompts: PromptAdapter;
}): Promise<ReadonlyArray<ProviderId> | null> {
  const { prompts } = request;
  const providerQuestion = {
    message: 'Which providers should Agent Session Pack manage?',
    options: request.inventory.rows.map(createProviderOption),
    required: false,
  };
  let selectedProviders = await prompts.multiselect<ProviderId>(providerQuestion);

  while (!prompts.isCancel(selectedProviders) && selectedProviders.length == 0) {
    prompts.note('Choose at least one provider or cancel setup.', 'No providers selected');
    selectedProviders = await prompts.multiselect<ProviderId>(providerQuestion);
  }

  if (prompts.isCancel(selectedProviders)) {
    return null;
  }

  return selectedProviders;
}

// Returns null when the user cancels.
export async function askColdThreshold(prompts: PromptAdapter): Promise<string | null> {
  const choice = await prompts.select<'7d' | '14d' | '30d' | 'custom'>({
    message: 'When is a session considered cold?',
    options: [
      {
        value: DEFAULT_COLD_AFTER,
        label: '7 days',
        hint: 'recommended; protects normal active work',
      },
      { value: '14d', label: '14 days', hint: 'safer for long-running sessions' },
      { value: '30d', label: '30 days', hint: 'conservative cleanup' },
      { value: 'custom', label: 'Custom', hint: 'enter 12h, 7d, 2w, or 30d' },
    ],
    initialValue: DEFAULT_COLD_AFTER,
  });

  if (prompts.isCancel(choice)) {
    return null;
  }

  if (choice != 'custom') {
    return choice;
  }

  const typedThreshold = await prompts.text({
    message: 'Enter cold threshold',
    placeholder: DEFAULT_COLD_AFTER,
    validate: findDurationProblem,
  });

  if (prompts.isCancel(typedThreshold)) {
    return null;
  }

  return typedThreshold;
}

interface VaultPathQuestion {
  readonly home: string;
  readonly prompts: PromptAdapter;
  readonly providers: ReadonlyArray<ProviderAdapter>;
}

// Returns null when the user cancels, or when the default folder cannot be used.
export async function askVaultPath(question: VaultPathQuestion): Promise<string | null> {
  const choice = await question.prompts.select<'default' | 'custom'>({
    message: 'Where should archives be stored?',
    options: [
      {
        value: 'default',
        label: DEFAULT_VAULT_PATH,
        hint: 'default local vault; manifests and compressed archives live here',
      },
      {
        value: 'custom',
        label: 'Custom path',
        hint: 'useful for external drive or synced disk',
      },
    ],
    initialValue: 'default',
  });

  if (question.prompts.isCancel(choice)) {
    return null;
  }

  if (choice == 'default') {
    return checkVaultPath(question, DEFAULT_VAULT_PATH);
  }

  return askCustomVaultPath(question);
}

async function askCustomVaultPath(question: VaultPathQuestion): Promise<string | null> {
  let vaultPath: string | null = null;

  while (vaultPath == null) {
    const typedPath = await question.prompts.text({
      message: 'Enter vault path',
      initialValue: DEFAULT_VAULT_PATH,
    });

    if (question.prompts.isCancel(typedPath)) {
      return null;
    }

    vaultPath = await checkVaultPath(question, typedPath);
  }

  return vaultPath;
}

// Returns null after showing the user why the path cannot be used.
async function checkVaultPath(
  question: VaultPathQuestion,
  inputPath: string,
): Promise<string | null> {
  const providerRoots: string[] = [];

  for (const provider of question.providers) {
    providerRoots.push(...provider.defaultRoots(question.home));
  }

  try {
    const validated = await validateVaultPath({ home: question.home, inputPath, providerRoots });
    return validated.path;
  } catch (error) {
    let problem = String(error);

    if (error instanceof Error) {
      problem = error.message;
    }

    question.prompts.note(problem, 'Invalid vault path');
    return null;
  }
}

function createProviderOption(
  inventoryRow: ProviderInventoryReport['rows'][number],
): PromptOption<ProviderId> {
  return {
    value: inventoryRow.provider,
    label: inventoryRow.provider,
    hint:
      PROVIDER_ARCHIVE_HINTS[inventoryRow.provider] ??
      'backup-only proof; native mutation disabled for safety',
  };
}

function findDurationProblem(duration: string | undefined): string | undefined {
  if (duration == null || parseDurationMs(duration) == null) {
    return 'Use a duration such as 12h, 7d, 2w, or 30d.';
  }

  return undefined;
}
