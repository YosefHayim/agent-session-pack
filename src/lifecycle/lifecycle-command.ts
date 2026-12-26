import { DEFAULT_COLD_AFTER } from '../pack/duration.js';
import {
  DEFAULT_PROVIDER_IDS,
  isRestoreOnLaunchEnabled,
  readSetupSettings,
  type SetupSettings,
  writeSetupSettings,
} from '../setup/settings.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { createDefaultVaultPath } from '../vault/paths.js';
import {
  createWrappersBinPath,
  installLifecycleWrappers,
  uninstallLifecycleWrappers,
} from './wrappers.js';

const DEFAULT_RESTORE_CACHE_AFTER = '7d';

interface LifecycleFlags {
  readonly action: string | undefined;
  readonly json: boolean | undefined;
  readonly home?: string | undefined;
  readonly now?: Date | undefined;
  readonly cliEntrypoint?: string | undefined;
}

export async function runLifecycleCommand(flags: LifecycleFlags): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  const action = flags.action?.trim().toLowerCase();

  if (action != 'enable' && action != 'disable' && action != 'status') {
    process.stderr.write('Unknown lifecycle action. Use enable, disable, or status.\n');
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const existingSettings = await readSetupSettings(home);
  const isJsonRequested = flags.json == true;

  if (action == 'status') {
    const vaultPath = existingSettings?.vaultPath ?? createDefaultVaultPath(home);
    const status = createLifecycleStatus({
      settings: existingSettings,
      vaultPath,
      action: undefined,
      maintainCommand: 'agent-session-pack maintain --dry-run --json',
    });

    writeLifecycleStatus(status, isJsonRequested);
    return { exitCode: EXIT_CODES.success };
  }

  const nextSettings = createLifecycleSettings({
    existingSettings,
    home,
    now: flags.now ?? new Date(),
    restoreOnLaunch: action == 'enable',
  });

  if (action == 'enable') {
    writeEnablePreview(nextSettings);
  }

  await writeSetupSettings({ home, config: nextSettings });

  if (action == 'enable') {
    await installLifecycleWrappers({
      vaultPath: nextSettings.vaultPath,
      cliEntrypoint: flags.cliEntrypoint ?? pickRunningCliEntrypoint(),
    });
  } else {
    await uninstallLifecycleWrappers(nextSettings.vaultPath);
  }

  const status = createLifecycleStatus({
    settings: nextSettings,
    vaultPath: nextSettings.vaultPath,
    action,
    maintainCommand: 'agent-session-pack maintain --apply --yes --json',
  });

  writeLifecycleStatus(status, isJsonRequested);
  return { exitCode: EXIT_CODES.success };
}

interface LifecycleSettingsRequest {
  readonly existingSettings: SetupSettings | null;
  readonly home: string;
  readonly now: Date;
  readonly restoreOnLaunch: boolean;
}

function createLifecycleSettings(request: LifecycleSettingsRequest): SetupSettings {
  const timestamp = request.now.toISOString();
  const existingSettings = request.existingSettings;

  if (existingSettings == null) {
    return {
      version: 1,
      providers: DEFAULT_PROVIDER_IDS,
      vaultPath: createDefaultVaultPath(request.home),
      coldAfter: DEFAULT_COLD_AFTER,
      createdAt: timestamp,
      updatedAt: timestamp,
      restoreOnLaunch: request.restoreOnLaunch,
      restoreCacheAfter: DEFAULT_RESTORE_CACHE_AFTER,
      packOnAgentExit: request.restoreOnLaunch,
    };
  }

  return {
    ...existingSettings,
    updatedAt: timestamp,
    restoreOnLaunch: request.restoreOnLaunch,
    restoreCacheAfter: existingSettings.restoreCacheAfter ?? DEFAULT_RESTORE_CACHE_AFTER,
    packOnAgentExit: request.restoreOnLaunch,
  };
}

function writeEnablePreview(settings: SetupSettings): void {
  const providerList = settings.providers.join(', ');
  const previewLines = [
    'lifecycle enable',
    `providers: ${providerList}`,
    `vaultPath: ${settings.vaultPath}`,
    `coldAfter: ${settings.coldAfter}`,
    'packOnAgentExit: true',
    '',
  ];

  process.stderr.write(previewLines.join('\n'));
}

// The wrappers must run the script that is running now. The build emits that script as dist/cli.js.
function pickRunningCliEntrypoint(): string {
  return process.argv[1] ?? 'agent-session-pack';
}

interface LifecycleStatusRequest {
  readonly settings: SetupSettings | null;
  readonly vaultPath: string;
  readonly action: string | undefined;
  readonly maintainCommand: string;
}

// The order of these fields is the order of the JSON output.
function createLifecycleStatus(request: LifecycleStatusRequest) {
  const { settings, vaultPath, action, maintainCommand } = request;
  const wrappersBin = createWrappersBinPath(vaultPath);

  return {
    restoreOnLaunch: isRestoreOnLaunchEnabled(settings),
    restoreCacheAfter: settings?.restoreCacheAfter,
    coldAfter: settings?.coldAfter,
    packOnAgentExit: settings?.packOnAgentExit == true,
    vaultPath,
    wrappersBin,
    pathHint: `export PATH="${wrappersBin}:$PATH"`,
    configPresent: settings != null,
    action,
    openCommand: 'agent-session-pack open --provider <id> <session> --json',
    maintainCommand,
  };
}

function writeLifecycleStatus(
  status: ReturnType<typeof createLifecycleStatus>,
  isJsonRequested: boolean,
): void {
  if (isJsonRequested) {
    const report = { command: 'lifecycle', ...status };

    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }

  let actionName = status.action;

  if (actionName == null) {
    actionName = 'status';
  }

  const lines = [`lifecycle ${actionName}`, `restoreOnLaunch: ${status.restoreOnLaunch}`];

  if (status.restoreCacheAfter != null) {
    lines.push(`restoreCacheAfter: ${status.restoreCacheAfter}`);
  }

  if (status.coldAfter != null) {
    lines.push(`coldAfter: ${status.coldAfter}`);
  }

  lines.push(
    `packOnAgentExit: ${status.packOnAgentExit}`,
    `vaultPath: ${status.vaultPath}`,
    `wrappersBin: ${status.wrappersBin}`,
    `pathHint: ${status.pathHint}`,
    `open: ${status.openCommand}`,
    `maintain: ${status.maintainCommand}`,
    `configPresent: ${status.configPresent}`,
  );

  process.stdout.write(`${lines.join('\n')}\n`);
}
