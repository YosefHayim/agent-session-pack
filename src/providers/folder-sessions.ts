import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { findFirstUuid } from './session-id.js';
import { slugifyTitle } from './session-title.js';
import type { DiscoveredSession, ProviderId, SessionStore } from './types.js';

export async function measureDirectorySession(path: string) {
  try {
    const rootStats = await stat(path);
    let sizeBytes = 0;
    let modifiedAt = rootStats.mtime;

    async function addFolderFiles(folder: string): Promise<void> {
      const entries = await readdir(folder, { withFileTypes: true });

      for (const entry of entries) {
        const childPath = join(folder, entry.name);

        if (entry.isDirectory()) {
          await addFolderFiles(childPath);
          continue;
        }

        if (!entry.isFile()) {
          continue;
        }

        const fileStats = await stat(childPath);
        sizeBytes += fileStats.size;

        if (fileStats.mtime.getTime() > modifiedAt.getTime()) {
          modifiedAt = fileStats.mtime;
        }
      }
    }

    await addFolderFiles(path);

    return { path, sizeBytes, modifiedAt };
  } catch (error) {
    throw new Error(`Could not measure session directory ${path}`, { cause: error });
  }
}

interface FolderDiscoverySettings {
  readonly provider: ProviderId;
  readonly store: SessionStore;
  // A folder holding one of these files is a session.
  readonly markers: ReadonlyArray<string>;
  readonly maxDepth: number;
  readonly excludedNames?: ReadonlyArray<string>;
  readonly activeSessionIds?: ReadonlySet<string>;
  readonly titleFromDirectory?: (path: string) => Promise<string>;
  readonly sessionIdFromDirectory?: (path: string) => string;
}

export async function discoverDirectoryProviderSessions(
  settings: FolderDiscoverySettings,
): Promise<ReadonlyArray<DiscoveredSession>> {
  const sessionFolders = await findSessionFolders(settings);
  const sessions: DiscoveredSession[] = [];

  for (const sessionFolder of sessionFolders) {
    const sessionId = readFolderSessionId(sessionFolder, settings);

    if (settings.activeSessionIds?.has(sessionId) == true) {
      continue;
    }

    const measuredFolder = await measureDirectorySession(sessionFolder);
    const title = await readFolderTitle(sessionFolder, sessionId, settings);

    sessions.push({
      id: sessionId,
      provider: settings.provider,
      title,
      slug: slugifyTitle(title),
      originalPath: sessionFolder,
      modifiedAt: measuredFolder.modifiedAt,
      sizeBytes: measuredFolder.sizeBytes,
      sourceKind: 'directory',
      status: 'live',
    });
  }

  return sessions;
}

function readFolderSessionId(sessionFolder: string, settings: FolderDiscoverySettings): string {
  if (settings.sessionIdFromDirectory != null) {
    return settings.sessionIdFromDirectory(sessionFolder);
  }

  const folderName = basename(sessionFolder);

  return findFirstUuid(folderName) ?? folderName;
}

async function readFolderTitle(
  sessionFolder: string,
  sessionId: string,
  settings: FolderDiscoverySettings,
): Promise<string> {
  if (settings.titleFromDirectory == null) {
    return sessionId;
  }

  try {
    const title = await settings.titleFromDirectory(sessionFolder);

    if (title.length == 0) {
      return sessionId;
    }

    return title;
  } catch {
    return sessionId;
  }
}

async function findSessionFolders(
  settings: FolderDiscoverySettings,
): Promise<ReadonlyArray<string>> {
  try {
    const rootStats = await stat(settings.store.path);

    if (!rootStats.isDirectory()) {
      return [];
    }
  } catch {
    return [];
  }

  const sessionFolders: string[] = [];
  const excludedNames = settings.excludedNames ?? [];

  async function searchFolder(folder: string, depth: number): Promise<void> {
    if (await hasMarkerFile(folder, settings.markers)) {
      sessionFolders.push(folder);
      return;
    }

    if (depth == settings.maxDepth) {
      return;
    }

    const entries = await readEntriesIfReadable(folder);

    for (const entry of entries) {
      const isSkipped = excludedNames.includes(entry.name) || entry.name.startsWith('.');

      if (entry.isDirectory() && !isSkipped) {
        await searchFolder(join(folder, entry.name), depth + 1);
      }
    }
  }

  await searchFolder(settings.store.path, 0);
  return sessionFolders;
}

async function readEntriesIfReadable(folder: string): Promise<ReadonlyArray<Dirent>> {
  try {
    return await readdir(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function hasMarkerFile(folder: string, markers: ReadonlyArray<string>): Promise<boolean> {
  for (const marker of markers) {
    try {
      const markerStats = await stat(join(folder, marker));

      if (markerStats.isFile()) {
        return true;
      }
    } catch {
      // A missing marker only means this is not that kind of session folder.
    }
  }

  return false;
}
