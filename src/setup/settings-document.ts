import { isJsonObject } from '../providers/json.js';
import { type ProviderId, readProviderId } from '../providers/types.js';
import type { SetupSettings } from './settings.js';

type SettingsFields = Readonly<Record<string, unknown>>;

const PROVIDER_LIST_MESSAGE = 'Setup settings field providers must be a list of provider ids.';

export function readSetupSettingsDocument(settingsDocument: unknown): SetupSettings {
  if (!isJsonObject(settingsDocument) || Array.isArray(settingsDocument)) {
    throw new Error('Setup settings must be an object.');
  }

  if (settingsDocument.version != 1) {
    throw new Error('Setup settings field version must be 1.');
  }

  return {
    version: 1,
    providers: readProviderList(settingsDocument.providers),
    vaultPath: readRequiredText(settingsDocument, 'vaultPath'),
    coldAfter: readRequiredText(settingsDocument, 'coldAfter'),
    createdAt: readRequiredText(settingsDocument, 'createdAt'),
    updatedAt: readRequiredText(settingsDocument, 'updatedAt'),
    restoreOnLaunch: readOptionalBoolean(settingsDocument, 'restoreOnLaunch'),
    restoreCacheAfter: readOptionalText(settingsDocument, 'restoreCacheAfter'),
    packOnAgentExit: readOptionalBoolean(settingsDocument, 'packOnAgentExit'),
  };
}

function readRequiredText(settingsFields: SettingsFields, fieldName: string): string {
  const field = settingsFields[fieldName];

  if (typeof field != 'string' || field.length == 0) {
    throw new Error(`Setup settings field ${fieldName} must be a string.`);
  }

  return field;
}

function readProviderList(field: unknown): ReadonlyArray<ProviderId> {
  if (!Array.isArray(field)) {
    throw new Error(PROVIDER_LIST_MESSAGE);
  }

  const providerIds: ProviderId[] = [];

  for (const candidate of field) {
    if (typeof candidate != 'string') {
      throw new Error(PROVIDER_LIST_MESSAGE);
    }

    const providerId = readProviderId(candidate);

    if (providerId == null) {
      throw new Error(PROVIDER_LIST_MESSAGE);
    }

    providerIds.push(providerId);
  }

  return providerIds;
}

function readOptionalBoolean(
  settingsFields: SettingsFields,
  fieldName: string,
): boolean | undefined {
  if (!Object.hasOwn(settingsFields, fieldName)) {
    return undefined;
  }

  const field = settingsFields[fieldName];

  if (typeof field != 'boolean') {
    throw new Error(`Setup settings field ${fieldName} must be a boolean.`);
  }

  return field;
}

function readOptionalText(settingsFields: SettingsFields, fieldName: string): string | undefined {
  if (!Object.hasOwn(settingsFields, fieldName)) {
    return undefined;
  }

  const field = settingsFields[fieldName];

  if (typeof field != 'string') {
    throw new Error(`Setup settings field ${fieldName} must be a string.`);
  }

  return field;
}
