import { join } from 'node:path';
import { discoverJsonlProviderSessions } from './jsonl-sessions.js';
import type { ProviderAdapter } from './types.js';

export const kiroProvider: ProviderAdapter = {
  id: 'kiro',
  label: 'Kiro',
  mode: 'archive',
  defaultRoots(home) {
    return [join(home, '.kiro', 'sessions')];
  },
  discover(store) {
    return discoverJsonlProviderSessions({ provider: 'kiro', store, excludePathParts: [] });
  },
};
