import { basename, join } from 'node:path';
import { discoverDirectoryProviderSessions } from './folder-sessions.js';
import { isJsonObject, readDocumentFile } from './json.js';
import type { ProviderAdapter } from './types.js';

const STATE_FILE_NAME = 'state.json';

export const kimiProvider: ProviderAdapter = {
  id: 'kimi',
  label: 'Kimi Code',
  mode: 'archive',
  defaultRoots(home) {
    return [join(home, '.kimi-code', 'sessions')];
  },
  discover(store) {
    return discoverDirectoryProviderSessions({
      provider: 'kimi',
      store,
      markers: [STATE_FILE_NAME],
      maxDepth: 3,
      titleFromDirectory: readStateTitle,
      sessionIdFromDirectory: readFolderSessionId,
    });
  },
};

function readFolderSessionId(sessionFolder: string): string {
  const folderName = basename(sessionFolder);
  const prefix = 'session_';

  if (folderName.startsWith(prefix)) {
    return folderName.slice(prefix.length);
  }

  return folderName;
}

async function readStateTitle(sessionFolder: string): Promise<string> {
  const state = await readDocumentFile(join(sessionFolder, STATE_FILE_NAME));

  if (isJsonObject(state) && typeof state.title == 'string' && state.title.trim().length > 0) {
    return state.title.trim();
  }

  return basename(sessionFolder);
}
