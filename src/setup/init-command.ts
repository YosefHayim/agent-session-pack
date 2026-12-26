import { DEFAULT_COLD_AFTER } from '../pack/duration.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { createDefaultVaultPath } from '../vault/paths.js';
import { runFirstSetup } from './first-setup.js';
import {
  createSettingsPath,
  DEFAULT_PROVIDER_IDS,
  readSetupSettings,
  writeSetupSettings,
} from './settings.js';

interface InitFlags {
  readonly apply?: boolean;
  readonly home?: string;
  readonly json?: boolean;
}

type SettingsStatus = 'already-exists' | 'saved';

export async function runInitCommand(flags: InitFlags): Promise<CommandExit> {
  if (flags.apply == true) {
    return applyDefaultSettings(flags);
  }

  if (flags.json == true) {
    writeJsonReport({ apply: false });
    return { exitCode: EXIT_CODES.success };
  }

  if (process.stdin.isTTY == true && process.stdout.isTTY == true) {
    await runFirstSetup();
    return { exitCode: EXIT_CODES.success };
  }

  writeHumanReport(['Dry run only. Re-run with --apply to write config.', 'No files changed.']);
  return { exitCode: EXIT_CODES.success };
}

async function applyDefaultSettings(flags: InitFlags): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  const settingsStatus = await saveDefaultSettingsOnce(home);

  if (flags.json == true) {
    writeJsonReport({ apply: true, settingsStatus });
    return { exitCode: EXIT_CODES.success };
  }

  const settingsPath = createSettingsPath(home);

  if (settingsStatus == 'already-exists') {
    writeHumanReport([`Settings already exist at ${settingsPath}.`, 'No files changed.']);
    return { exitCode: EXIT_CODES.success };
  }

  writeHumanReport([`Saved the default settings to ${settingsPath}.`]);
  return { exitCode: EXIT_CODES.success };
}

async function saveDefaultSettingsOnce(home: string): Promise<SettingsStatus> {
  const savedSettings = await readSetupSettings(home);

  if (savedSettings != null) {
    return 'already-exists';
  }

  const timestamp = new Date().toISOString();

  await writeSetupSettings({
    home,
    config: {
      version: 1,
      providers: DEFAULT_PROVIDER_IDS,
      vaultPath: createDefaultVaultPath(home),
      coldAfter: DEFAULT_COLD_AFTER,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  });

  return 'saved';
}

function writeJsonReport(applied: {
  readonly apply: boolean;
  readonly settingsStatus?: SettingsStatus;
}): void {
  const initReport = {
    vaultPath: '~/.agent-session-pack',
    coldAfter: DEFAULT_COLD_AFTER,
    restoreCacheAfter: '7d',
    lifecycle: 'manual-proof-only',
    plannedLifecycle: 'restore-on-launch-pack-on-close',
    ...applied,
  };

  process.stdout.write(`${JSON.stringify(initReport)}\n`);
}

function writeHumanReport(outcomeLines: ReadonlyArray<string>): void {
  const lines = [
    'Agent Session Pack init',
    'Defaults: vault ~/.agent-session-pack, coldAfter 7d, restoreCacheAfter 7d.',
    'Lifecycle target: restore selected provider sessions on relaunch, then pack cold sessions after close.',
    'Provider selection will be explicit before lifecycle hooks are written.',
    ...outcomeLines,
  ];

  process.stdout.write(`${lines.join('\n')}\n`);
}
