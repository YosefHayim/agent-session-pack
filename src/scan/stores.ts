import type { DiscoveredSession, ProviderAdapter, SessionStore } from '../providers/types.js';
import { isPathPresent } from '../shared/file-system.js';

export interface ScanReport {
  readonly sessions: ReadonlyArray<DiscoveredSession>;
}

export async function scanStores(request: {
  readonly stores: ReadonlyArray<SessionStore>;
  readonly providers: ReadonlyArray<ProviderAdapter>;
}): Promise<ScanReport> {
  const sessions: DiscoveredSession[] = [];

  for (const store of request.stores) {
    const provider = request.providers.find(function isProviderOfStore(adapter) {
      return adapter.id == store.provider;
    });

    if (provider != null) {
      const storeSessions = await discoverStoreSessions(provider, store);
      sessions.push(...storeSessions);
    }
  }

  return { sessions };
}

export async function discoverStoreSessions(
  provider: ProviderAdapter,
  store: SessionStore,
): Promise<ReadonlyArray<DiscoveredSession>> {
  if (!(await isPathPresent(store.path))) {
    return [];
  }

  try {
    return await provider.discover(store);
  } catch (discoveryError) {
    // A store removed while it was being read holds no sessions, so that is not a failure.
    if (!(await isPathPresent(store.path))) {
      return [];
    }

    throw discoveryError;
  }
}
