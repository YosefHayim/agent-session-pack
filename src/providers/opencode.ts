import { join } from 'node:path';
import { discoverDirectoryProviderSessions } from './folder-sessions.js';
import { discoverJsonlProviderSessions } from './jsonl-sessions.js';
import type { ProviderAdapter } from './types.js';

export const opencodeProvider: ProviderAdapter = {
  id: 'opencode',
  label: 'OpenCode',
  mode: 'archive',
  defaultRoots(home) {
    return [join(home, '.local', 'share', 'opencode'), join(home, '.opencode')];
  },
  async discover(store) {
    const folderSessions = await discoverDirectoryProviderSessions({
      provider: 'opencode',
      store,
      markers: ['session.json', 'info.json', 'meta.json'],
      maxDepth: 6,
      excludedNames: ['log', 'logs', 'bin', 'node_modules'],
    });

    if (folderSessions.length > 0) {
      return folderSessions;
    }

    return discoverJsonlProviderSessions({
      provider: 'opencode',
      store,
      excludePathParts: ['log', 'logs', 'node_modules'],
    });
  },
};
