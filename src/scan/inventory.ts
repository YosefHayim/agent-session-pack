import { type PromptAdapter, runWithSpinner } from '../prompts/adapter.js';
import { listColdSessions, sumSessionBytes } from '../providers/session-size.js';
import type {
  DiscoveredSession,
  ProviderAdapter,
  ProviderId,
  ProviderMode,
} from '../providers/types.js';
import { describeBytes } from '../shared/byte-text.js';
import { isPathPresent } from '../shared/file-system.js';

type ProviderInventoryStatus = 'backup-only' | 'missing' | 'ready';

interface ProviderInventorySummary {
  readonly provider: ProviderId;
  readonly label: string;
  readonly mode: ProviderMode;
  readonly sessions: number;
  readonly coldSessions: number;
  readonly guardedRecentSessions: number;
  readonly totalBytes: number;
  readonly candidateBytes: number;
  readonly paths: ReadonlyArray<string>;
  readonly status: ProviderInventoryStatus;
}

export interface ProviderInventoryReport {
  readonly rows: ReadonlyArray<ProviderInventorySummary>;
}

interface InventoryRequest {
  readonly home: string;
  readonly providers: ReadonlyArray<ProviderAdapter>;
  readonly olderThanMs: number;
  readonly now: Date;
}

export async function inspectProviderInventory(
  request: InventoryRequest,
): Promise<ProviderInventoryReport> {
  const rows: ProviderInventorySummary[] = [];

  for (const provider of request.providers) {
    const summary = await summarizeProvider(provider, request);
    rows.push(summary);
  }

  return { rows };
}

async function summarizeProvider(
  provider: ProviderAdapter,
  request: InventoryRequest,
): Promise<ProviderInventorySummary> {
  const roots = provider.defaultRoots(request.home);
  const existingRoots: string[] = [];
  const sessions: DiscoveredSession[] = [];

  for (const root of roots) {
    if (await isPathPresent(root)) {
      const rootSessions = await provider.discover({ provider: provider.id, path: root });
      existingRoots.push(root);
      sessions.push(...rootSessions);
    }
  }

  const status = pickInventoryStatus(provider, sessions);

  // Only sessions that can be packed are counted as cold or recent.
  let coldSessions: ReadonlyArray<DiscoveredSession> = [];
  let guardedRecentSessionCount = 0;

  if (status == 'ready') {
    coldSessions = listColdSessions(sessions, request.now, request.olderThanMs);
    guardedRecentSessionCount = sessions.length - coldSessions.length;
  }

  // With no store found, the places that were looked in are shown instead.
  let paths = roots;

  if (existingRoots.length > 0) {
    paths = existingRoots;
  }

  return {
    provider: provider.id,
    label: provider.label,
    mode: provider.mode,
    sessions: sessions.length,
    coldSessions: coldSessions.length,
    guardedRecentSessions: guardedRecentSessionCount,
    totalBytes: sumSessionBytes(sessions),
    candidateBytes: sumSessionBytes(coldSessions),
    paths,
    status,
  };
}

function pickInventoryStatus(
  provider: ProviderAdapter,
  sessions: ReadonlyArray<DiscoveredSession>,
): ProviderInventoryStatus {
  if (sessions.length == 0) {
    return 'missing';
  }

  if (provider.mode == 'backup-only') {
    return 'backup-only';
  }

  return 'ready';
}

interface InventorySpinnerRequest extends InventoryRequest {
  readonly prompts: PromptAdapter;
  readonly startMessage: string;
  readonly stopMessage: string;
}

export function loadInventoryWithSpinner(
  request: InventorySpinnerRequest,
): Promise<ProviderInventoryReport> {
  return runWithSpinner({
    prompts: request.prompts,
    startMessage: request.startMessage,
    stopMessage: request.stopMessage,
    task: function inspectInventory() {
      return inspectProviderInventory(request);
    },
  });
}

export function createProviderInventoryTable(report: ProviderInventoryReport): string {
  if (report.rows.length == 0) {
    return 'No provider stores found.';
  }

  const providerLines = report.rows.map(createInventoryLine);

  return [
    'Provider   Mode         Sessions   Cold   Guarded recent   Size       Path',
    ...providerLines,
  ].join('\n');
}

function createInventoryLine(summary: ProviderInventorySummary): string {
  const provider = summary.provider.padEnd(10);
  const mode = summary.mode.padEnd(12);
  const sessions = String(summary.sessions).padStart(8);
  const cold = String(summary.coldSessions).padStart(6);
  const guarded = String(summary.guardedRecentSessions).padStart(16);
  const size = describeBytes(summary.candidateBytes).padEnd(10);
  const paths = summary.paths.join(', ');

  return `${provider} ${mode} ${sessions}   ${cold}   ${guarded}   ${size} ${paths}`;
}
