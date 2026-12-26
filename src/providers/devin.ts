import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isJsonObject } from './json.js';
import { slugifyTitle } from './session-title.js';
import type { DiscoveredSession, ProviderAdapter } from './types.js';

const SESSIONS_QUERY = `
SELECT
  s.id AS id,
  COALESCE(NULLIF(TRIM(s.title), ''), s.id) AS title,
  s.created_at AS createdAt,
  s.last_activity_at AS modifiedAt,
  CAST(
    COALESCE((SELECT SUM(LENGTH(content)) FROM prompt_history WHERE session_id = s.id), 0) +
    COALESCE((SELECT SUM(LENGTH(chat_message) + LENGTH(COALESCE(metadata, ''))) FROM message_nodes WHERE session_id = s.id), 0) +
    COALESCE((SELECT SUM(LENGTH(rendered_html)) FROM rendered_commits WHERE session_id = s.id), 0) +
    COALESCE((SELECT SUM(LENGTH(COALESCE(tool_call_json, '')) + LENGTH(COALESCE(tool_call_update_json, ''))) FROM tool_call_state WHERE session_id = s.id), 0)
    AS INTEGER
  ) AS sizeBytes
FROM sessions s
WHERE s.hidden = 0
ORDER BY s.last_activity_at DESC
`;

export const devinProvider: ProviderAdapter = {
  id: 'devin',
  label: 'Devin',
  mode: 'backup-only',
  defaultRoots(home) {
    return [join(home, '.local', 'share', 'devin', 'cli')];
  },
  async discover(store) {
    const databasePath = join(store.path, 'sessions.db');
    let databaseStats: Awaited<ReturnType<typeof stat>>;

    try {
      databaseStats = await stat(databasePath);
    } catch {
      return [];
    }

    const storedSessions = await readStoredSessions(databasePath);

    // With no readable sessions, the whole database is listed so it can still be backed up.
    if (storedSessions.length == 0) {
      return [
        {
          id: 'sessions-db',
          provider: 'devin',
          title: 'Devin sessions database',
          slug: 'devin-sessions-database',
          originalPath: databasePath,
          modifiedAt: databaseStats.mtime,
          sizeBytes: databaseStats.size,
          sourceKind: 'file',
          status: 'live',
        },
      ];
    }

    return storedSessions.map(function toDiscoveredSession(storedSession): DiscoveredSession {
      let sizeBytes = databaseStats.size;

      if (storedSession.sizeBytes > 0) {
        sizeBytes = storedSession.sizeBytes;
      }

      return {
        id: storedSession.id,
        provider: 'devin',
        title: storedSession.title,
        slug: slugifyTitle(storedSession.title),
        originalPath: databasePath,
        createdAt: readDateFromTimestamp(storedSession.createdAt),
        modifiedAt: readDateFromTimestamp(storedSession.modifiedAt),
        sizeBytes,
        sourceKind: 'file',
        status: 'live',
      };
    });
  },
};

interface StoredSession {
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly modifiedAt: number;
  readonly sizeBytes: number;
}

// Returns an empty list when the database cannot be read or any row is not understood.
async function readStoredSessions(databasePath: string): Promise<ReadonlyArray<StoredSession>> {
  try {
    const runFile = promisify(execFile);
    // A locked or huge database must not hang the scan forever.
    const printout = await runFile('sqlite3', ['-json', databasePath, SESSIONS_QUERY], {
      timeout: 60_000,
    });
    const rows: unknown = JSON.parse(printout.stdout);

    if (!Array.isArray(rows)) {
      return [];
    }

    const storedSessions: StoredSession[] = [];

    for (const row of rows) {
      const storedSession = readStoredSession(row);

      if (storedSession == null) {
        return [];
      }

      storedSessions.push(storedSession);
    }

    return storedSessions;
  } catch {
    return [];
  }
}

function readStoredSession(row: unknown): StoredSession | null {
  if (!isJsonObject(row)) {
    return null;
  }

  const { id, title, createdAt, modifiedAt, sizeBytes } = row;

  if (typeof id != 'string' || typeof title != 'string') {
    return null;
  }

  if (
    typeof createdAt != 'number' ||
    typeof modifiedAt != 'number' ||
    typeof sizeBytes != 'number'
  ) {
    return null;
  }

  if (![createdAt, modifiedAt, sizeBytes].every(Number.isFinite)) {
    return null;
  }

  return { id, title, createdAt, modifiedAt, sizeBytes };
}

function readDateFromTimestamp(timestamp: number): Date {
  const largestTimestampInSeconds = 9_999_999_999;

  if (timestamp > largestTimestampInSeconds) {
    return new Date(timestamp);
  }

  return new Date(timestamp * 1000);
}
