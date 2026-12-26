import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { allProviders } from '../providers/all.js';
import type { ProviderAdapter, ProviderId } from '../providers/types.js';
import {
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  readFileSystemErrorCode,
} from '../shared/file-system.js';
import { createDefaultVaultPath } from '../vault/paths.js';
import { readSetupSettingsDocument } from './settings-document.js';

export interface SetupSettings {
  readonly version: 1;
  readonly providers: ReadonlyArray<ProviderId>;
  readonly vaultPath: string;
  readonly coldAfter: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly restoreOnLaunch?: boolean;
  readonly restoreCacheAfter?: string;
  readonly packOnAgentExit?: boolean;
}

// Saved when settings are written before setup asked which agents to manage.
export const DEFAULT_PROVIDER_IDS = allProviders.map(function toProviderId(provider) {
  return provider.id;
});

export function isRestoreOnLaunchEnabled(settings: SetupSettings | null): boolean {
  return settings?.restoreOnLaunch == true;
}

export function createSettingsPath(home: string): string {
  return join(home, '.agent-session-pack', 'config.json');
}

export async function readSetupSettings(home: string): Promise<SetupSettings | null> {
  const settingsPath = createSettingsPath(home);
  let settingsText: string | null;

  try {
    settingsText = await readSettingsText(settingsPath);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }

  if (settingsText == null) {
    return null;
  }

  const settingsDocument: unknown = JSON.parse(settingsText);

  return readSetupSettingsDocument(settingsDocument);
}

export async function findVaultPath(home: string): Promise<string> {
  const savedSettings = await readSetupSettings(home);

  return pickVaultPath(home, savedSettings);
}

// For commands that have already read the settings. Before the first setup there are none.
export function pickVaultPath(home: string, savedSettings: SetupSettings | null): string {
  if (savedSettings == null) {
    return createDefaultVaultPath(home);
  }

  return savedSettings.vaultPath;
}

// Before the first setup nothing is chosen yet, so every agent is included.
export async function findChosenProviders(home: string): Promise<ReadonlyArray<ProviderAdapter>> {
  const savedSettings = await readSetupSettings(home);

  if (savedSettings == null) {
    return allProviders;
  }

  return allProviders.filter(function isChosenInSetup(provider) {
    return savedSettings.providers.includes(provider.id);
  });
}

interface SettingsToWrite {
  readonly home: string;
  readonly config: SetupSettings;
}

export async function writeSetupSettings(request: SettingsToWrite): Promise<void> {
  const settingsPath = createSettingsPath(request.home);
  // Write a private copy first, then rename it over the config, so a crash never leaves half a file.
  const stagingPath = `${settingsPath}.${process.pid}.staging`;

  try {
    await mkdir(dirname(settingsPath), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    await mkdir(request.config.vaultPath, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    await writeFile(stagingPath, `${JSON.stringify(request.config, null, 2)}\n`, {
      flag: 'wx',
      mode: PRIVATE_FILE_MODE,
    });
    await rename(stagingPath, settingsPath);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  } finally {
    await rm(stagingPath, { force: true });
  }
}

async function readSettingsText(settingsPath: string): Promise<string | null> {
  try {
    return await readFile(settingsPath, 'utf8');
  } catch (error) {
    if (readFileSystemErrorCode(error) == 'ENOENT') {
      return null;
    }

    throw new Error(String(error), { cause: error });
  }
}
