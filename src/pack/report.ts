import {
  calculateSavedPercent,
  describeBytes,
  describeOptionalBytes,
  describeOptionalPercent,
} from '../shared/byte-text.js';
import { describeStatus, describeTouched } from '../shared/report-text.js';
import type { PackSessionsReport } from './pack-all-providers.js';
import { createThresholdPreviewBlock } from './plan-report.js';

interface PackCounts {
  readonly foundSessions: number;
  readonly candidateSessions: number;
  readonly packedSessions: number;
  readonly beforeBytes: number;
  readonly archiveBytes: number | undefined;
  readonly savedBytes: number | undefined;
  readonly savedPercent: number | undefined;
  readonly touchedOriginals: boolean;
}

export function createHumanPackReport(
  report: PackSessionsReport,
  settings: { readonly olderThan: string },
): string {
  let modeLabel = 'dry-run';
  let totalStatus = 'dry-run';
  let confirmationLine = 'No files changed. Re-run with --apply to pack cold sessions.';

  if (report.apply) {
    modeLabel = 'apply';
    totalStatus = 'applied';
    confirmationLine =
      'Confirmed. Originals are removed only after verified archives and manifests.';
  }

  const providerLines: string[] = [];
  const skippedLines: string[] = [];

  for (const row of report.rows) {
    const status = describeStatus(row.status, row.reason);
    const providerLine = createTableLine({
      provider: row.provider,
      mode: row.mode,
      counts: row,
      status,
    });
    providerLines.push(providerLine);

    for (const skippedSession of row.skippedSessions) {
      skippedLines.push(`Skipped ${skippedSession.originalPath}: ${skippedSession.reason}`);
    }
  }

  const totalLine = createTableLine({
    provider: 'total',
    mode: '',
    counts: sumPackCounts(report.rows),
    status: totalStatus,
  });

  return [
    'Pack all providers',
    '',
    `Mode: ${modeLabel}`,
    `Cold threshold: ${settings.olderThan}`,
    `Vault: ${report.vaultPath}`,
    confirmationLine,
    '',
    'Provider   Sessions  Mode         Candidates  Packed  Before     Archive    Saved      Saved %  Touch  Status',
    ...providerLines,
    '--------   --------  ----         ----------  ------  ------     -------    -----      -------  -----  ------',
    totalLine,
    '',
    ...skippedLines,
    ...createThresholdPreviewBlock(report.thresholdPreviews),
  ].join('\n');
}

function createTableLine(cells: {
  readonly provider: string;
  readonly mode: string;
  readonly counts: PackCounts;
  readonly status: string;
}): string {
  const counts = cells.counts;
  const provider = cells.provider.padEnd(10);
  const sessions = String(counts.foundSessions).padEnd(9);
  const mode = cells.mode.padEnd(12);
  const candidates = String(counts.candidateSessions).padStart(10);
  const packed = String(counts.packedSessions).padStart(6);
  const before = describeBytes(counts.beforeBytes).padEnd(10);
  const archive = describeOptionalBytes(counts.archiveBytes, 'pending').padEnd(10);
  const saved = describeOptionalBytes(counts.savedBytes, 'pending').padEnd(10);
  const savedPercent = describeOptionalPercent(counts.savedPercent, 'pending').padEnd(8);
  const touched = describeTouched(counts.touchedOriginals).padEnd(6);

  return `${provider} ${sessions} ${mode} ${candidates}  ${packed}  ${before} ${archive} ${saved} ${savedPercent} ${touched} ${cells.status}`;
}

// The archive total, and what follows from it, is unknown when any provider has no archive size.
function sumPackCounts(rows: ReadonlyArray<PackCounts>): PackCounts {
  let foundSessions = 0;
  let candidateSessions = 0;
  let packedSessions = 0;
  let beforeBytes = 0;
  let knownArchiveBytes = 0;
  let touchedOriginals = false;

  for (const row of rows) {
    foundSessions += row.foundSessions;
    candidateSessions += row.candidateSessions;
    packedSessions += row.packedSessions;
    beforeBytes += row.beforeBytes;
    knownArchiveBytes += row.archiveBytes ?? 0;
    touchedOriginals = touchedOriginals || row.touchedOriginals;
  }

  const totals = {
    foundSessions,
    candidateSessions,
    packedSessions,
    beforeBytes,
    touchedOriginals,
  };
  const isAnyArchiveSizeMissing = rows.some(function hasNoArchiveSize(row) {
    return row.archiveBytes == null;
  });

  if (isAnyArchiveSizeMissing) {
    return { ...totals, archiveBytes: undefined, savedBytes: undefined, savedPercent: undefined };
  }

  return {
    ...totals,
    archiveBytes: knownArchiveBytes,
    savedBytes: beforeBytes - knownArchiveBytes,
    savedPercent: calculateSavedPercent(beforeBytes, knownArchiveBytes),
  };
}
