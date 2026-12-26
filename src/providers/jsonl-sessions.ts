import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readSessionIdFromPath } from './session-id.js';
import { readSessionTitle, slugifyTitle } from './session-title.js';
import type { DiscoveredSession, ProviderId, SessionStore } from './types.js';

interface JsonlFile {
  readonly path: string;
  readonly sizeBytes: number;
  readonly modifiedAt: Date;
}

interface CollectSettings {
  readonly excludePathParts: ReadonlyArray<string>;
}

export async function collectJsonlSessions(
  root: string,
  settings: CollectSettings,
): Promise<ReadonlyArray<JsonlFile>> {
  const entries = await readFolderEntries(root);
  const files: JsonlFile[] = [];

  for (const entry of entries) {
    if (settings.excludePathParts.includes(entry.name)) {
      continue;
    }

    const childPath = join(root, entry.name);

    if (entry.isDirectory()) {
      const nestedFiles = await collectJsonlSessions(childPath, settings);
      files.push(...nestedFiles);
      continue;
    }

    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) {
      continue;
    }

    const fileStats = await readFileStats(childPath);

    files.push({ path: childPath, sizeBytes: fileStats.size, modifiedAt: fileStats.mtime });
  }

  return files;
}

async function readFolderEntries(folder: string) {
  try {
    return await readdir(folder, { withFileTypes: true });
  } catch (error) {
    throw new Error(`Could not read session files in ${folder}`, { cause: error });
  }
}

async function readFileStats(filePath: string) {
  try {
    return await stat(filePath);
  } catch (error) {
    throw new Error(`Could not read session files in ${filePath}`, { cause: error });
  }
}

interface JsonlDiscoverySettings {
  readonly provider: ProviderId;
  readonly store: SessionStore;
  readonly excludePathParts: ReadonlyArray<string>;
}

export async function discoverJsonlProviderSessions(
  settings: JsonlDiscoverySettings,
): Promise<ReadonlyArray<DiscoveredSession>> {
  const files = await collectJsonlSessions(settings.store.path, {
    excludePathParts: settings.excludePathParts,
  });
  const sessions: DiscoveredSession[] = [];

  for (const file of files) {
    const title = await readSessionTitle(file.path);

    sessions.push({
      id: readSessionIdFromPath(file.path),
      provider: settings.provider,
      title,
      slug: slugifyTitle(title),
      originalPath: file.path,
      modifiedAt: file.modifiedAt,
      sizeBytes: file.sizeBytes,
      sourceKind: 'file',
      status: 'live',
    });
  }

  return sessions;
}
