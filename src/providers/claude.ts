import { join } from 'node:path';
import { discoverJsonlProviderSessions } from './jsonl-sessions.js';
import type { ProviderAdapter } from './types.js';

export const claudeCodeProvider: ProviderAdapter = {
  id: 'claude',
  label: 'Claude Code',
  mode: 'archive',
  defaultRoots(home) {
    return [join(home, '.claude', 'projects')];
  },
  discover(store) {
    return discoverJsonlProviderSessions({
      provider: 'claude',
      store,
      excludePathParts: ['subagents'],
    });
  },
};
