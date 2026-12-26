import { cp, mkdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type {
  DiscoveredSession,
  ProviderAdapter,
  ProviderId,
  ProviderMode,
  SessionOriginKind,
} from '../providers/types.js';
import { discoverStoreSessions } from '../scan/stores.js';
import { calculateSavedPercent } from '../shared/byte-text.js';
import { createTitlePreview } from '../shared/report-text.js';
import { writeVerifiedArchive } from '../vault/archive-writer.js';
import { createZstdCompression } from '../vault/compression.js';
import { readSha256Path } from '../vault/hash.js';
import { selectNewestSessionWithinSize } from './sample.js';

const MAX_ARCHIVE_SAMPLE_BYTES = 25 * 1024 * 1024;
const MAX_BACKUP_SAMPLE_BYTES = 128 * 1024 * 1024;

interface ProviderEvidence {
  readonly provider: ProviderId;
  readonly foundSessions: number;
  readonly sampledSources: number;
  readonly mode: ProviderMode;
  readonly sourceBytes?: number;
  readonly archiveBytes?: number;
  readonly savedPercent?: number;
  readonly byteExact?: boolean;
  readonly originalTouched: boolean;
  readonly titlePreview?: string;
  readonly originalPath?: string;
  readonly fixturePath?: string;
  readonly archivePath?: string;
  readonly restoredPath?: string;
  readonly originalSha256?: string;
  readonly fixtureSha256?: string;
  readonly restoredSha256?: string;
  readonly maxEvidenceSourceBytes?: number;
  readonly sourceKind?: SessionOriginKind;
}

export interface LocalEvidenceReport {
  readonly scope: 'sampled-copy-proof';
  readonly workRoot: string;
  readonly evidence: ReadonlyArray<ProviderEvidence>;
}

export async function runLocalEvidence(request: {
  readonly home: string;
  readonly workRoot: string;
  readonly providers: ReadonlyArray<ProviderAdapter>;
}): Promise<LocalEvidenceReport> {
  const evidence: ProviderEvidence[] = [];

  for (const provider of request.providers) {
    const sessions = await discoverProviderSessions(provider, request.home);
    let maxSampleBytes = MAX_ARCHIVE_SAMPLE_BYTES;

    if (provider.mode == 'backup-only') {
      maxSampleBytes = MAX_BACKUP_SAMPLE_BYTES;
    }

    const sample = selectNewestSessionWithinSize(sessions, maxSampleBytes);

    if (sample == null) {
      continue;
    }

    if (sample.sizeBytes > maxSampleBytes) {
      evidence.push({
        provider: provider.id,
        foundSessions: sessions.length,
        sampledSources: 0,
        mode: provider.mode,
        originalTouched: false,
        maxEvidenceSourceBytes: maxSampleBytes,
      });
      continue;
    }

    const fixtureFolder = join(request.workRoot, provider.id);
    const proof = await proveOnCopy(sample, fixtureFolder);
    evidence.push({
      provider: provider.id,
      foundSessions: sessions.length,
      sampledSources: 1,
      mode: provider.mode,
      ...proof,
      maxEvidenceSourceBytes: maxSampleBytes,
      savedPercent: calculateSavedPercent(proof.sourceBytes, proof.archiveBytes),
    });
  }

  return {
    scope: 'sampled-copy-proof',
    workRoot: request.workRoot,
    evidence,
  };
}

async function discoverProviderSessions(
  provider: ProviderAdapter,
  home: string,
): Promise<ReadonlyArray<DiscoveredSession>> {
  const sessions: DiscoveredSession[] = [];

  for (const root of provider.defaultRoots(home)) {
    const rootSessions = await discoverStoreSessions(provider, {
      provider: provider.id,
      path: root,
    });
    sessions.push(...rootSessions);
  }

  return sessions;
}

// Packs and unpacks a copy of the session. The real session is only read.
async function proveOnCopy(session: DiscoveredSession, fixtureFolder: string) {
  const originKind = session.sourceKind ?? 'file';
  const fileName = basename(session.originalPath);
  const fixturePath = join(fixtureFolder, fileName);
  const restoredPath = join(fixtureFolder, `restored-${fileName}`);
  let archivePath = join(fixtureFolder, `${fileName}.zst`);

  if (originKind == 'directory') {
    archivePath = join(fixtureFolder, `${fileName}.tar.zst`);
  }

  await mkdir(fixtureFolder, { recursive: true });
  await rm(fixturePath, { force: true, recursive: true });
  await rm(archivePath, { force: true, recursive: true });
  await rm(restoredPath, { force: true, recursive: true });
  await cp(session.originalPath, fixturePath, { recursive: originKind == 'directory' });

  const verified = await writeVerifiedArchive({
    sessionId: session.id,
    sessionPath: fixturePath,
    archivePath,
    restoredPath,
    apply: false,
    compression: createZstdCompression(),
    sourceKind: originKind,
  });
  const originalSha256 = await readSha256Path(session.originalPath, originKind);
  const isByteExact =
    originalSha256 == verified.sourceSha256 && verified.sourceSha256 == verified.restoredSha256;

  // The JSON report prints these fields in this order.
  return {
    sourceKind: originKind,
    titlePreview: createTitlePreview(session.title),
    originalPath: session.originalPath,
    fixturePath,
    archivePath,
    restoredPath,
    originalSha256,
    fixtureSha256: verified.sourceSha256,
    restoredSha256: verified.restoredSha256,
    byteExact: isByteExact,
    originalTouched: false,
    sourceBytes: verified.sourceBytes,
    archiveBytes: verified.archiveBytes,
  };
}
