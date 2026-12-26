import { type FSWatcher, watch } from 'node:fs';
import type { ProviderId } from '../providers/types.js';
import { ensureSessionRestored } from '../restore/find-and-restore.js';
import { type CompressionAdapter, createZstdCompression } from '../vault/compression.js';
import { listVaultSessionManifests, type SessionManifest } from '../vault/manifest.js';
import { findArchivedStubCondition } from '../vault/stub.js';

export const DEFAULT_POLL_INTERVAL_MS = 750;

export interface SessionWatchEvent {
  readonly sessionId: string;
  readonly provider: ProviderId;
  readonly status: string;
  readonly originalPath: string;
}

interface WatchSessionStubsRequest {
  readonly home: string;
  readonly vaultPath: string;
  readonly provider: ProviderId | undefined;
  readonly compression?: CompressionAdapter;
  readonly pollIntervalMs?: number;
  readonly shouldStop: () => boolean;
  readonly onEvent?: (event: SessionWatchEvent) => void;
}

type CheckTrigger = 'file-event' | 'poll';

export async function watchSessionStubs(request: WatchSessionStubsRequest): Promise<void> {
  const pollIntervalMs = request.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const restoreStubIfNeeded = createStubRestorer(request);
  const fileWatchers = new Map<string, FSWatcher>();

  while (!request.shouldStop()) {
    const manifests = await listVaultSessionManifests(request.vaultPath);
    const watchedManifests = manifests.filter(function isWatchedProvider(manifest) {
      return request.provider == null || manifest.provider == request.provider;
    });

    for (const manifest of watchedManifests) {
      addFileWatcher(fileWatchers, manifest, restoreStubIfNeeded);
    }

    closeUnlistedWatchers(fileWatchers, watchedManifests);

    for (const manifest of watchedManifests) {
      await restoreStubIfNeeded(manifest, 'poll');
    }

    await new Promise<void>(function schedulePollWakeUp(wakeUp) {
      setTimeout(wakeUp, pollIntervalMs);
    });
  }

  for (const watcher of fileWatchers.values()) {
    watcher.close();
  }
}

function createStubRestorer(request: WatchSessionStubsRequest) {
  const compression = request.compression ?? createZstdCompression();
  const restoringPaths = new Set<string>();

  return async function restoreStubIfNeeded(manifest: SessionManifest, trigger: CheckTrigger) {
    const originKind = manifest.sourceKind ?? 'file';
    const stubCondition = await findArchivedStubCondition(manifest.originalPath, originKind);

    if (stubCondition == 'not-stub') {
      return;
    }

    // File stubs only materialize on fs events (reads/writes from the provider).
    if (trigger == 'poll' && (originKind == 'file' || stubCondition == 'untouched')) {
      return;
    }

    // One write fires several fs events; concurrent restores would share one staging path.
    if (restoringPaths.has(manifest.originalPath)) {
      return;
    }

    restoringPaths.add(manifest.originalPath);

    try {
      const report = await ensureSessionRestored({
        command: 'ensure-restored',
        home: request.home,
        vaultPath: request.vaultPath,
        selector: manifest.sessionId,
        selectorMatch: 'exact',
        provider: manifest.provider,
        compression,
        restoreOnLaunchEnabled: true,
        requireLifecycleEnabled: false,
      });

      request.onEvent?.({
        sessionId: manifest.sessionId,
        provider: manifest.provider,
        status: report.status,
        originalPath: manifest.originalPath,
      });
    } finally {
      restoringPaths.delete(manifest.originalPath);
    }
  };
}

function addFileWatcher(
  fileWatchers: Map<string, FSWatcher>,
  manifest: SessionManifest,
  restoreStubIfNeeded: ReturnType<typeof createStubRestorer>,
): void {
  if (fileWatchers.has(manifest.originalPath)) {
    return;
  }

  try {
    const watcher = watch(
      manifest.originalPath,
      { persistent: true },
      function restoreOnFileEvent() {
        void restoreStubIfNeeded(manifest, 'file-event');
      },
    );

    fileWatchers.set(manifest.originalPath, watcher);
  } catch {
    // Path may not exist yet; poll path will create watchers later.
  }
}

function closeUnlistedWatchers(
  fileWatchers: Map<string, FSWatcher>,
  manifests: ReadonlyArray<SessionManifest>,
): void {
  const listedPaths = new Set(
    manifests.map(function toOriginalPath(manifest) {
      return manifest.originalPath;
    }),
  );

  for (const [path, watcher] of fileWatchers) {
    if (!listedPaths.has(path)) {
      watcher.close();
      fileWatchers.delete(path);
    }
  }
}
