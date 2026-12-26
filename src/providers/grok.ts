import { basename, join } from 'node:path';
import { discoverDirectoryProviderSessions } from './folder-sessions.js';
import { isJsonObject, readDocumentFile } from './json.js';
import type { ProviderAdapter } from './types.js';

const SUMMARY_FILE_NAME = 'summary.json';

export const grokProvider: ProviderAdapter = {
  id: 'grok',
  label: 'Grok',
  mode: 'archive',
  defaultRoots(home) {
    return [join(home, '.grok', 'sessions')];
  },
  async discover(store) {
    const activeSessionsPath = join(store.path, '..', 'active_sessions.json');
    const activeSessionIds = await readActiveSessionIds(activeSessionsPath);

    return discoverDirectoryProviderSessions({
      provider: 'grok',
      store,
      markers: [SUMMARY_FILE_NAME, 'updates.jsonl', 'events.jsonl'],
      maxDepth: 3,
      activeSessionIds,
      titleFromDirectory: readSummaryTitle,
      sessionIdFromDirectory: basename,
    });
  },
};

async function readActiveSessionIds(path: string): Promise<ReadonlySet<string>> {
  const activeSessions = await readDocumentFile(path);
  const sessionIds = new Set<string>();

  if (!Array.isArray(activeSessions)) {
    return sessionIds;
  }

  for (const activeSession of activeSessions) {
    if (isJsonObject(activeSession) && typeof activeSession.session_id == 'string') {
      sessionIds.add(activeSession.session_id);
    }
  }

  return sessionIds;
}

async function readSummaryTitle(sessionFolder: string): Promise<string> {
  const folderName = basename(sessionFolder);
  const summary = await readDocumentFile(join(sessionFolder, SUMMARY_FILE_NAME));

  if (!isJsonObject(summary)) {
    return folderName;
  }

  const sessionSummary = summary.session_summary;

  if (typeof sessionSummary == 'string' && sessionSummary.trim().length > 0) {
    return sessionSummary.trim();
  }

  const agentName = summary.agent_name;
  let workingFolder: unknown = null;

  if (isJsonObject(summary.info)) {
    workingFolder = summary.info.cwd;
  }

  if (typeof agentName == 'string' && agentName.trim().length > 0) {
    if (typeof workingFolder == 'string') {
      return `${agentName} @ ${basename(workingFolder)}`;
    }

    return `${agentName} @ ${folderName}`;
  }

  if (typeof workingFolder == 'string' && workingFolder.trim().length > 0) {
    return basename(workingFolder);
  }

  return folderName;
}
