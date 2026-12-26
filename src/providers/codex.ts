import { join } from 'node:path';
import { discoverJsonlProviderSessions } from './jsonl-sessions.js';
import type { ProviderAdapter } from './types.js';

export const codexProvider: ProviderAdapter = {
  id: 'codex',
  label: 'Codex',
  mode: 'archive',
  defaultRoots(home) {
    return [join(home, '.codex', 'sessions')];
  },
  discover(store) {
    return discoverJsonlProviderSessions({ provider: 'codex', store, excludePathParts: [] });
  },
};
