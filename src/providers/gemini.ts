import { join } from 'node:path';
import { discoverDirectoryProviderSessions } from './folder-sessions.js';
import { discoverJsonlProviderSessions } from './jsonl-sessions.js';
import type { ProviderAdapter } from './types.js';

const EXCLUDED_FOLDER_NAMES = ['bin', 'node_modules', 'extensions'];

export const geminiProvider: ProviderAdapter = {
  id: 'gemini',
  label: 'Gemini CLI',
  mode: 'archive',
  defaultRoots(home) {
    return [join(home, '.gemini'), join(home, '.gemini', 'tmp')];
  },
  async discover(store) {
    const folderSessions = await discoverDirectoryProviderSessions({
      provider: 'gemini',
      store,
      markers: ['checkpoint.json', 'chat.json', 'session.json', 'history.json'],
      maxDepth: 5,
      excludedNames: EXCLUDED_FOLDER_NAMES,
    });

    if (folderSessions.length > 0) {
      return folderSessions;
    }

    return discoverJsonlProviderSessions({
      provider: 'gemini',
      store,
      excludePathParts: EXCLUDED_FOLDER_NAMES,
    });
  },
};
