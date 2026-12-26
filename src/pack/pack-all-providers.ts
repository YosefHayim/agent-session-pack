import { listColdSessions, sumSessionBytes } from '../providers/session-size.js';
import type {
  DiscoveredSession,
  ProviderAdapter,
  ProviderId,
  ProviderMode,
} from '../providers/types.js';
import { calculateSavedPercent } from '../shared/byte-text.js';
import { isPathPresent, pickErrorMessage } from '../shared/file-system.js';
import type { CompressionAdapter } from '../vault/compression.js';
import { withVaultLock } from '../vault/lock.js';
import { findArchivedStubCondition } from '../vault/stub.js';
import { packSession, type SessionPacking } from './pack-one-session.js';
import { createPackThresholdPreviews, type PackThresholdPreview } from './plan.js';

interface SkippedPackSession {
  readonly sessionId: string;
  readonly originalPath: string;
  readonly reason: string;
}

interface PackSessionSummary {
  readonly provider: ProviderId;
  readonly mode: ProviderMode;
  readonly foundSessions: number;
  readonly candidateSessions: number;
  readonly packedSessions: number;
  readonly beforeBytes: number;
  readonly archiveBytes: number | undefined;
  readonly savedBytes: number | undefined;
  readonly savedPercent: number | undefined;
  readonly touchedOriginals: boolean;
  readonly status: 'backup-only' | 'dry-run' | 'missing' | 'no-candidates' | 'packed';
  readonly reason: string | undefined;
  readonly skippedSessions: ReadonlyArray<SkippedPackSession>;
}

export interface PackSessionsReport {
  readonly command: 'pack';
  readonly apply: boolean;
  readonly vaultPath: string;
  readonly rows: ReadonlyArray<PackSessionSummary>;
  readonly thresholdPreviews: ReadonlyArray<PackThresholdPreview>;
}

interface PackProviderSessionsRequest {
  readonly home: string;
  readonly vaultPath: string;
  readonly providers: ReadonlyArray<ProviderAdapter>;
  readonly olderThan: string;
  readonly olderThanMs: number;
  readonly now: Date;
  readonly apply: boolean;
  readonly compression: CompressionAdapter;
}

export async function packProviderSessions(
  request: PackProviderSessionsRequest,
): Promise<PackSessionsReport> {
  const rows: PackSessionSummary[] = [];
  const packableSessions: DiscoveredSession[] = [];

  for (const provider of request.providers) {
    const sessions = await discoverExistingProviderSessions(provider, request.home);

    if (sessions != null && provider.mode != 'backup-only') {
      packableSessions.push(...sessions);
    }

    const row = await packOneProvider(provider, sessions, request);
    rows.push(row);
  }

  return {
    command: 'pack',
    apply: request.apply,
    vaultPath: request.vaultPath,
    rows,
    thresholdPreviews: createPackThresholdPreviews({
      now: request.now,
      olderThan: request.olderThan,
      sessions: packableSessions,
    }),
  };
}

// null means that none of the provider's folders exist.
async function discoverExistingProviderSessions(
  provider: ProviderAdapter,
  home: string,
): Promise<ReadonlyArray<DiscoveredSession> | null> {
  const roots = provider.defaultRoots(home);
  const sessions: DiscoveredSession[] = [];
  let hasExistingRoot = false;

  for (const root of roots) {
    const doesRootExist = await isPathPresent(root);

    if (!doesRootExist) {
      continue;
    }

    hasExistingRoot = true;
    const discoveredSessions = await provider.discover({ provider: provider.id, path: root });

    for (const session of discoveredSessions) {
      const originKind = session.sourceKind ?? 'file';
      const stubCondition = await findArchivedStubCondition(session.originalPath, originKind);

      // A stub already points at an archive; packing it again would replace that archive with the stub.
      if (stubCondition == 'not-stub') {
        sessions.push(session);
      }
    }
  }

  if (!hasExistingRoot) {
    return null;
  }

  return sessions;
}

async function packOneProvider(
  provider: ProviderAdapter,
  sessions: ReadonlyArray<DiscoveredSession> | null,
  request: PackProviderSessionsRequest,
): Promise<PackSessionSummary> {
  const nothingPacked = {
    provider: provider.id,
    mode: provider.mode,
    foundSessions: 0,
    candidateSessions: 0,
    packedSessions: 0,
    beforeBytes: 0,
    archiveBytes: undefined,
    savedBytes: undefined,
    savedPercent: undefined,
    touchedOriginals: false,
  };

  if (sessions == null) {
    return {
      ...nothingPacked,
      status: 'missing',
      reason: 'provider store not found',
      skippedSessions: [],
    };
  }

  const nothingPackedYet = { ...nothingPacked, foundSessions: sessions.length };

  if (provider.mode == 'backup-only') {
    return {
      ...nothingPackedYet,
      status: 'backup-only',
      reason: 'backup-only provider is not mutated',
      skippedSessions: [],
    };
  }

  const candidates = listColdSessions(sessions, request.now, request.olderThanMs);

  if (candidates.length == 0) {
    return {
      ...nothingPackedYet,
      status: 'no-candidates',
      reason: 'no sessions older than threshold',
      skippedSessions: [],
    };
  }

  if (request.apply == false) {
    return {
      ...nothingPackedYet,
      candidateSessions: candidates.length,
      beforeBytes: sumSessionBytes(candidates),
      status: 'dry-run',
      reason: '--apply required to write archives',
      skippedSessions: [],
    };
  }

  const archived = await withVaultLock(request.vaultPath, function archiveWhileLocked() {
    return packCandidates(candidates, request);
  });

  return {
    ...nothingPackedYet,
    candidateSessions: candidates.length,
    packedSessions: archived.packedSessions,
    beforeBytes: archived.beforeBytes,
    archiveBytes: archived.archiveBytes,
    savedBytes: archived.beforeBytes - archived.archiveBytes,
    savedPercent: calculateSavedPercent(archived.beforeBytes, archived.archiveBytes),
    touchedOriginals: archived.packedSessions > 0,
    status: 'packed',
    reason: undefined,
    skippedSessions: archived.skippedSessions,
  };
}

async function packCandidates(
  candidates: ReadonlyArray<DiscoveredSession>,
  request: PackProviderSessionsRequest,
) {
  let archiveBytes = 0;
  let beforeBytes = 0;
  let packedSessions = 0;
  const skippedSessions: SkippedPackSession[] = [];

  for (const session of candidates) {
    const sessionPacking = await tryToPackSession(session, request);

    if (sessionPacking.status == 'skipped') {
      skippedSessions.push({
        sessionId: session.id,
        originalPath: session.originalPath,
        reason: sessionPacking.reason,
      });
      continue;
    }

    archiveBytes += sessionPacking.archiveBytes;
    beforeBytes += sessionPacking.sourceBytes;
    packedSessions += 1;
  }

  return { archiveBytes, beforeBytes, packedSessions, skippedSessions };
}

async function tryToPackSession(
  session: DiscoveredSession,
  request: PackProviderSessionsRequest,
): Promise<SessionPacking> {
  try {
    return await packSession({
      session,
      compression: request.compression,
      now: request.now,
      vaultPath: request.vaultPath,
    });
  } catch (error) {
    // One broken session must not stop the rest. The error names where its files are now.
    return { status: 'skipped', reason: `could not pack: ${pickErrorMessage(error)}` };
  }
}
