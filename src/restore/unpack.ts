import type { ProviderAdapter, ProviderId } from '../providers/types.js';
import { readStatPath } from '../shared/file-system.js';
import type { CompressionAdapter } from '../vault/compression.js';
import { listVaultSessionManifests, type SessionManifest } from '../vault/manifest.js';
import { restoreManifest } from './restore-from-manifest.js';

interface UnpackCounts {
  readonly archivedSessions: number;
  readonly restoredSessions: number;
  readonly alreadyPresentSessions: number;
  readonly conflictSessions: number;
  readonly beforeBytes: number;
  readonly archiveBytes: number;
  readonly restoredBytes: number;
  readonly touchedOriginals: boolean;
}

interface UnpackSessionSummary extends UnpackCounts {
  readonly provider: ProviderId;
  readonly status: 'already-present' | 'conflict' | 'dry-run' | 'no-archives' | 'restored';
  readonly reason: string | undefined;
  readonly conflictCopyPaths: ReadonlyArray<string>;
}

export interface UnpackSessionsReport {
  readonly command: 'unpack';
  readonly apply: boolean;
  readonly vaultPath: string;
  readonly rows: ReadonlyArray<UnpackSessionSummary>;
}

interface UnpackProviderSessionsRequest {
  readonly home: string;
  readonly vaultPath: string;
  readonly providers: ReadonlyArray<ProviderAdapter>;
  readonly apply: boolean;
  readonly compression: CompressionAdapter;
}

export async function unpackProviderSessions(
  request: UnpackProviderSessionsRequest,
): Promise<UnpackSessionsReport> {
  const manifests = await listVaultSessionManifests(request.vaultPath);
  const summaries: UnpackSessionSummary[] = [];

  for (const provider of request.providers) {
    const providerManifests = manifests.filter(function isFromProvider(manifest) {
      return manifest.provider == provider.id;
    });

    const summary = await unpackOneProvider(request, provider.id, providerManifests);
    summaries.push(summary);
  }

  return {
    command: 'unpack',
    apply: request.apply,
    vaultPath: request.vaultPath,
    rows: summaries,
  };
}

async function unpackOneProvider(
  request: UnpackProviderSessionsRequest,
  provider: ProviderId,
  manifests: ReadonlyArray<SessionManifest>,
): Promise<UnpackSessionSummary> {
  const nothingRestored = {
    provider,
    archivedSessions: manifests.length,
    restoredSessions: 0,
    alreadyPresentSessions: 0,
    conflictSessions: 0,
    beforeBytes: sumSourceBytes(manifests),
    archiveBytes: await sumArchiveBytes(manifests),
    restoredBytes: 0,
    touchedOriginals: false,
  };

  if (manifests.length == 0) {
    return {
      ...nothingRestored,
      status: 'no-archives',
      reason: 'no manifests found in vault',
      conflictCopyPaths: [],
    };
  }

  if (request.apply == false) {
    return {
      ...nothingRestored,
      status: 'dry-run',
      reason: '--apply required to restore originals',
      conflictCopyPaths: [],
    };
  }

  const { counts, conflictCopyPaths } = await restoreManifests(request, manifests);
  const applied = { ...nothingRestored, ...counts };

  if (counts.conflictSessions > 0) {
    return {
      ...applied,
      status: 'conflict',
      reason: 'live file differs from manifest hash',
      conflictCopyPaths,
    };
  }

  if (counts.restoredSessions > 0) {
    return { ...applied, status: 'restored', reason: undefined, conflictCopyPaths };
  }

  return { ...applied, status: 'already-present', reason: undefined, conflictCopyPaths };
}

async function restoreManifests(
  request: UnpackProviderSessionsRequest,
  manifests: ReadonlyArray<SessionManifest>,
) {
  const restoredManifests: SessionManifest[] = [];
  const conflictCopyPaths: string[] = [];
  let alreadyPresentSessions = 0;
  let conflictSessions = 0;

  for (const manifest of manifests) {
    const manifestRestore = await restoreManifest({
      compression: request.compression,
      home: request.home,
      manifest,
      vaultPath: request.vaultPath,
    });

    if (manifestRestore.status == 'restored') {
      restoredManifests.push(manifest);
    } else if (manifestRestore.status == 'conflict') {
      conflictSessions += 1;
    } else {
      alreadyPresentSessions += 1;
    }

    if (manifestRestore.conflictCopyPath != null) {
      conflictCopyPaths.push(manifestRestore.conflictCopyPath);
    }
  }

  const counts = {
    restoredSessions: restoredManifests.length,
    alreadyPresentSessions,
    conflictSessions,
    restoredBytes: sumSourceBytes(restoredManifests),
    touchedOriginals: restoredManifests.length > 0,
  };

  return { counts, conflictCopyPaths };
}

function sumSourceBytes(manifests: ReadonlyArray<SessionManifest>): number {
  let sourceBytes = 0;

  for (const manifest of manifests) {
    sourceBytes += manifest.sourceBytes;
  }

  return sourceBytes;
}

async function sumArchiveBytes(manifests: ReadonlyArray<SessionManifest>): Promise<number> {
  let archiveBytes = 0;

  for (const manifest of manifests) {
    if (manifest.archiveBytes == null) {
      const archiveStats = await readStatPath(manifest.archivePath);
      archiveBytes += archiveStats.size;
    } else {
      archiveBytes += manifest.archiveBytes;
    }
  }

  return archiveBytes;
}

export function sumUnpackCounts(summaries: ReadonlyArray<UnpackCounts>): UnpackCounts {
  const totals = {
    archivedSessions: 0,
    restoredSessions: 0,
    alreadyPresentSessions: 0,
    conflictSessions: 0,
    beforeBytes: 0,
    archiveBytes: 0,
    restoredBytes: 0,
    touchedOriginals: false,
  };

  for (const summary of summaries) {
    totals.archivedSessions += summary.archivedSessions;
    totals.restoredSessions += summary.restoredSessions;
    totals.alreadyPresentSessions += summary.alreadyPresentSessions;
    totals.conflictSessions += summary.conflictSessions;
    totals.beforeBytes += summary.beforeBytes;
    totals.archiveBytes += summary.archiveBytes;
    totals.restoredBytes += summary.restoredBytes;
    totals.touchedOriginals = totals.touchedOriginals || summary.touchedOriginals;
  }

  return totals;
}
