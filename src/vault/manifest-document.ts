import { type ProviderId, readProviderId, readSessionOriginKind } from '../providers/types.js';
import type { SessionManifest } from './manifest.js';

const NOT_AN_OBJECT_MESSAGE = 'Session manifest must be an object.';
const NOT_A_PROVIDER_MESSAGE = 'Session manifest field provider must be a provider id.';
const NOT_AN_ORIGIN_KIND_MESSAGE = 'Session manifest field sourceKind must be file or directory.';

export function parseSessionManifest(parsed: unknown): SessionManifest {
  if (typeof parsed != 'object' || parsed == null || Array.isArray(parsed)) {
    throw new Error(NOT_AN_OBJECT_MESSAGE);
  }

  const fields: Record<string, unknown> = { ...parsed };

  const requiredFields = {
    sessionId: readRequiredText(fields, 'sessionId'),
    provider: readProvider(fields.provider),
    title: readRequiredText(fields, 'title'),
    slug: readRequiredText(fields, 'slug'),
    originalPath: readRequiredText(fields, 'originalPath'),
    archivePath: readRequiredText(fields, 'archivePath'),
    sourceSha256: readRequiredText(fields, 'sourceSha256'),
    sourceBytes: readRequiredNumber(fields, 'sourceBytes'),
    archivedAt: readRequiredText(fields, 'archivedAt'),
  };

  let archiveBytes: number | undefined;

  if (Object.hasOwn(fields, 'archiveBytes')) {
    archiveBytes = readRequiredNumber(fields, 'archiveBytes');
  }

  // Manifests written before this field existed only described single files.
  let sourceKind: SessionManifest['sourceKind'] = 'file';

  if (Object.hasOwn(fields, 'sourceKind')) {
    sourceKind = readOriginKind(fields.sourceKind);
  }

  let restoredAt: string | undefined;

  if (Object.hasOwn(fields, 'restoredAt')) {
    restoredAt = readRequiredText(fields, 'restoredAt');
  }

  return { ...requiredFields, archiveBytes, sourceKind, restoredAt };
}

function readRequiredText(fields: Record<string, unknown>, fieldName: string): string {
  const field = fields[fieldName];

  if (typeof field != 'string' || field.length == 0) {
    throw new Error(`Session manifest field ${fieldName} must be a string.`);
  }

  return field;
}

function readRequiredNumber(fields: Record<string, unknown>, fieldName: string): number {
  const field = fields[fieldName];

  if (typeof field != 'number' || Number.isFinite(field) == false) {
    throw new Error(`Session manifest field ${fieldName} must be a number.`);
  }

  return field;
}

function readProvider(field: unknown): ProviderId {
  if (typeof field != 'string') {
    throw new Error(NOT_A_PROVIDER_MESSAGE);
  }

  const providerId = readProviderId(field);

  if (providerId == null) {
    throw new Error(NOT_A_PROVIDER_MESSAGE);
  }

  return providerId;
}

function readOriginKind(field: unknown): SessionManifest['sourceKind'] {
  if (typeof field != 'string') {
    throw new Error(NOT_AN_ORIGIN_KIND_MESSAGE);
  }

  const originKind = readSessionOriginKind(field);

  if (originKind == null) {
    throw new Error(NOT_AN_ORIGIN_KIND_MESSAGE);
  }

  return originKind;
}
