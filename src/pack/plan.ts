import { listColdSessions, sumSessionBytes } from '../providers/session-size.js';
import type { DiscoveredSession, ProviderId, ProviderMode } from '../providers/types.js';
import { findSaferAndBroaderAges } from './duration.js';

interface PackPlanProvider {
  readonly id: ProviderId;
  readonly label: string;
  readonly mode: ProviderMode;
}

interface PackPlanRequest {
  readonly now: Date;
  readonly olderThan: string;
  readonly olderThanMs: number;
  readonly sessions: ReadonlyArray<DiscoveredSession>;
  readonly providers: ReadonlyArray<PackPlanProvider>;
}

interface PackPlanRow {
  readonly provider: ProviderId;
  readonly mode: ProviderMode;
  readonly scannedSessions: number;
  readonly candidateSessions: number;
  readonly beforeBytes: number;
  readonly afterDryRunBytes: number;
  readonly cleanupBytes: number;
  readonly applySupport: 'backup-only' | 'ready';
}

export interface PackThresholdPreview {
  readonly kind: 'broader' | 'max' | 'safer';
  readonly olderThan: string;
  readonly candidateSessions: number;
  readonly beforeBytes: number;
}

export interface PackPlan {
  readonly rows: ReadonlyArray<PackPlanRow>;
  readonly thresholdPreviews: ReadonlyArray<PackThresholdPreview>;
}

interface ThresholdPreviewsRequest {
  readonly now: Date;
  readonly olderThan: string;
  readonly sessions: ReadonlyArray<DiscoveredSession>;
}

export function createPackPlan(request: PackPlanRequest): PackPlan {
  const rows = request.providers.map(function toPlanRow(provider) {
    return createPlanRow(provider, request);
  });

  const archiveProviderIds: ProviderId[] = [];

  for (const provider of request.providers) {
    if (provider.mode == 'archive') {
      archiveProviderIds.push(provider.id);
    }
  }

  const archiveSessions = request.sessions.filter(function isFromArchiveProvider(session) {
    return archiveProviderIds.includes(session.provider);
  });

  return {
    rows,
    thresholdPreviews: createPackThresholdPreviews({
      now: request.now,
      olderThan: request.olderThan,
      sessions: archiveSessions,
    }),
  };
}

export function createPackThresholdPreviews(
  request: ThresholdPreviewsRequest,
): ReadonlyArray<PackThresholdPreview> {
  const maxPreview = createThresholdPreview('max', { olderThan: '0h', olderThanMs: 0 }, request);
  const ages = findSaferAndBroaderAges(request.olderThan);

  if (ages == null) {
    return [maxPreview];
  }

  const saferPreview = createThresholdPreview('safer', ages.safer, request);
  const broaderPreview = createThresholdPreview('broader', ages.broader, request);

  return [saferPreview, broaderPreview, maxPreview];
}

function createPlanRow(provider: PackPlanProvider, request: PackPlanRequest): PackPlanRow {
  const providerSessions = request.sessions.filter(function isFromProvider(session) {
    return session.provider == provider.id;
  });

  if (provider.mode == 'backup-only') {
    return {
      provider: provider.id,
      mode: provider.mode,
      scannedSessions: providerSessions.length,
      candidateSessions: 0,
      beforeBytes: 0,
      afterDryRunBytes: 0,
      cleanupBytes: 0,
      applySupport: 'backup-only',
    };
  }

  const candidates = listColdSessions(providerSessions, request.now, request.olderThanMs);
  const beforeBytes = sumSessionBytes(candidates);

  return {
    provider: provider.id,
    mode: provider.mode,
    scannedSessions: providerSessions.length,
    candidateSessions: candidates.length,
    beforeBytes,
    afterDryRunBytes: beforeBytes,
    cleanupBytes: 0,
    applySupport: 'ready',
  };
}

function createThresholdPreview(
  kind: PackThresholdPreview['kind'],
  age: { readonly olderThan: string; readonly olderThanMs: number },
  request: ThresholdPreviewsRequest,
): PackThresholdPreview {
  const candidates = listColdSessions(request.sessions, request.now, age.olderThanMs);

  return {
    kind,
    olderThan: age.olderThan,
    candidateSessions: candidates.length,
    beforeBytes: sumSessionBytes(candidates),
  };
}
