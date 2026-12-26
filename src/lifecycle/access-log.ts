import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProviderId } from '../providers/types.js';

interface SessionAccessEvent {
  readonly provider: ProviderId;
  readonly sessionId: string;
  readonly accessedAt: string;
}

interface SaveSessionAccessRequest {
  readonly vaultPath: string;
  readonly provider: ProviderId;
  readonly sessionId: string;
  readonly accessedAt: Date;
}

interface SessionAccessedSinceRequest {
  readonly events: ReadonlyArray<SessionAccessEvent>;
  readonly provider: ProviderId;
  readonly sessionId: string;
  readonly sinceMs: number;
}

export function createAccessLogPath(vaultPath: string): string {
  return join(vaultPath, 'access-log.jsonl');
}

export async function saveSessionAccess(request: SaveSessionAccessRequest): Promise<void> {
  const accessLogPath = createAccessLogPath(request.vaultPath);
  const accessEvent: SessionAccessEvent = {
    provider: request.provider,
    sessionId: request.sessionId,
    accessedAt: request.accessedAt.toISOString(),
  };

  try {
    await mkdir(request.vaultPath, { recursive: true });
    await appendFile(accessLogPath, `${JSON.stringify(accessEvent)}\n`);
  } catch (error) {
    throw new Error(String(error), { cause: error });
  }
}

export function isSessionAccessedSince(request: SessionAccessedSinceRequest): boolean {
  return request.events.some(function isRecentAccessOfSession(event) {
    return (
      event.provider == request.provider &&
      event.sessionId == request.sessionId &&
      Date.parse(event.accessedAt) >= request.sinceMs
    );
  });
}
