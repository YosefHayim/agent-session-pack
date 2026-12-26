import { join } from 'node:path';
import { isPathPresent } from '../shared/file-system.js';
import { discoverDirectoryProviderSessions } from './folder-sessions.js';
import { discoverJsonlProviderSessions } from './jsonl-sessions.js';
import type { DiscoveredSession, ProviderAdapter, SessionStore } from './types.js';

const EXCLUDED_FOLDER_NAMES = ['bin', 'node_modules', 'extensions'];

export const geminiProvider: ProviderAdapter = {
  id: 'gemini',
  label: 'Gemini CLI',
  mode: 'archive',
  defaultRoots(home) {
    return [join(home, '.gemini')];
  },
  async discover(store) {
    const storeSessions = await discoverFolderOrFileSessions(store);
    const temporaryFolder = join(store.path, 'tmp');

    if (!(await isPathPresent(temporaryFolder))) {
      return storeSessions;
    }

    // Searching tmp on its own finds sessions that are too deep for the search above, and
    // single-file sessions when the store also holds session folders.
    const temporarySessions = await discoverFolderOrFileSessions({
      provider: 'gemini',
      path: temporaryFolder,
    });

    const storeSessionPaths = storeSessions.map(function toOriginalPath(session) {
      return session.originalPath;
    });

    const missedSessions = temporarySessions.filter(function isNotFoundYet(session) {
      return !storeSessionPaths.includes(session.originalPath);
    });

    return [...storeSessions, ...missedSessions];
  },
};

async function discoverFolderOrFileSessions(
  store: SessionStore,
): Promise<ReadonlyArray<DiscoveredSession>> {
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
}
