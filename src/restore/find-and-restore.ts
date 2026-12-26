import { allProviders } from '../providers/all.js';
import type { ProviderId } from '../providers/types.js';
import type { CompressionAdapter } from '../vault/compression.js';
import { listVaultSessionManifests, type SessionManifest } from '../vault/manifest.js';
import { type ManifestRestore, restoreManifest } from './restore-from-manifest.js';
import { findPackedSession, type SelectorMode } from './selector.js';

export type RestoreCommandName = 'ensure-restored' | 'open' | 'restore';

type EnsureRestoredStatus =
  | 'already-present'
  | 'ambiguous-selector'
  | 'backup-only'
  | 'conflict'
  | 'lifecycle-disabled'
  | 'missing-archive'
  | 'restored';

interface SelectorCandidate {
  readonly provider: ProviderId;
  readonly sessionId: string;
  readonly title: string;
}

export interface EnsureRestoredReport {
  readonly command: RestoreCommandName;
  readonly status: EnsureRestoredStatus;
  readonly restoreOnLaunchEnabled: boolean;
  readonly provider: ProviderId | undefined;
  readonly sessionId: string | undefined;
  readonly originalPath: string | undefined;
  readonly archivePath: string | undefined;
  readonly reason: string | undefined;
  readonly candidates?: ReadonlyArray<SelectorCandidate>;
  readonly conflictCopyPath?: string | null;
}

export function isSessionUsable(report: EnsureRestoredReport): boolean {
  return report.status == 'restored' || report.status == 'already-present';
}

interface EnsureSessionRestoredRequest {
  readonly command: RestoreCommandName;
  readonly home: string;
  readonly vaultPath: string;
  readonly selector: string;
  readonly selectorMatch: SelectorMode;
  readonly provider: ProviderId | undefined;
  readonly compression: CompressionAdapter;
  readonly restoreOnLaunchEnabled: boolean;
  readonly requireLifecycleEnabled: boolean;
}

export async function ensureSessionRestored(
  request: EnsureSessionRestoredRequest,
): Promise<EnsureRestoredReport> {
  const { command } = request;
  const noSessionFields = {
    restoreOnLaunchEnabled: request.restoreOnLaunchEnabled,
    provider: request.provider,
    sessionId: undefined,
    originalPath: undefined,
    archivePath: undefined,
  };

  if (request.requireLifecycleEnabled && request.restoreOnLaunchEnabled == false) {
    return {
      command,
      status: 'lifecycle-disabled',
      ...noSessionFields,
      reason:
        'restore-on-launch is disabled; enable with `agent-session-pack lifecycle enable` or use `unpack` / `restore` manually',
    };
  }

  const selection = findPackedSession({
    selector: request.selector,
    provider: request.provider,
    manifests: await listVaultSessionManifests(request.vaultPath),
    match: request.selectorMatch,
  });

  if (selection.status == 'ambiguous') {
    return {
      command,
      status: 'ambiguous-selector',
      ...noSessionFields,
      reason: describeAmbiguousSelector(selection.candidates),
      candidates: selection.candidates.map(function toCandidate(manifest) {
        return {
          provider: manifest.provider,
          sessionId: manifest.sessionId,
          title: manifest.title,
        };
      }),
    };
  }

  if (selection.status == 'not-found') {
    return {
      command,
      status: 'missing-archive',
      ...noSessionFields,
      reason: 'no vault manifest matched the selector',
    };
  }

  const { manifest } = selection;
  const sessionFields = {
    restoreOnLaunchEnabled: request.restoreOnLaunchEnabled,
    provider: manifest.provider,
    sessionId: manifest.sessionId,
    originalPath: manifest.originalPath,
    archivePath: manifest.archivePath,
  };

  const provider = allProviders.find(function isSessionProvider(knownProvider) {
    return knownProvider.id == manifest.provider;
  });

  if (provider?.mode == 'backup-only') {
    return {
      command,
      status: 'backup-only',
      ...sessionFields,
      reason: 'backup-only provider stores are not mutated',
    };
  }

  const manifestRestore = await restoreManifest({
    compression: request.compression,
    home: request.home,
    manifest,
    vaultPath: request.vaultPath,
  });

  return {
    command,
    status: manifestRestore.status,
    ...sessionFields,
    reason: describeManifestRestore(manifestRestore),
    conflictCopyPath: manifestRestore.conflictCopyPath,
  };
}

function describeAmbiguousSelector(manifests: ReadonlyArray<SessionManifest>): string {
  const selectors = manifests.map(function toSelector(manifest) {
    return `${manifest.provider}:${manifest.sessionId}`;
  });

  return `selector matches ${manifests.length} sessions: ${selectors.join(', ')}; use a longer selector or provider:id`;
}

function describeManifestRestore(manifestRestore: ManifestRestore): string | undefined {
  if (manifestRestore.status == 'conflict') {
    return 'live file differs from manifest hash; not overwritten';
  }

  if (manifestRestore.status == 'already-present') {
    return 'native session already matches archive';
  }

  if (manifestRestore.conflictCopyPath != null) {
    return `new data written after packing was kept at ${manifestRestore.conflictCopyPath}`;
  }

  return undefined;
}
