import type { DiscoveredSession } from './types.js';

export function sumSessionBytes(sessions: ReadonlyArray<DiscoveredSession>): number {
  let totalBytes = 0;

  for (const session of sessions) {
    totalBytes += session.sizeBytes;
  }

  return totalBytes;
}

export function listColdSessions(
  sessions: ReadonlyArray<DiscoveredSession>,
  now: Date,
  olderThanMs: number,
): DiscoveredSession[] {
  const cutoffTime = now.getTime() - olderThanMs;

  return sessions.filter(function isModifiedBeforeCutoff(session) {
    return session.modifiedAt.getTime() < cutoffTime;
  });
}
