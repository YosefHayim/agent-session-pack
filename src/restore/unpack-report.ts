import { describeBytes } from '../shared/byte-text.js';
import { describeStatus, describeTouched } from '../shared/report-text.js';
import { sumUnpackCounts, type UnpackSessionsReport } from './unpack.js';

export function createHumanUnpackReport(report: UnpackSessionsReport): string {
  let modeLabel = 'dry-run';
  let totalStatus = 'dry-run';
  let applyNotice = 'No files changed. Re-run with --apply to restore archived sessions.';

  if (report.apply) {
    modeLabel = 'apply';
    totalStatus = 'applied';
    applyNotice = 'Confirmed. Existing changed live files are not overwritten.';
  }

  const providerLines: string[] = [];
  const conflictCopyLines: string[] = [];

  for (const summary of report.rows) {
    const status = describeStatus(summary.status, summary.reason);
    providerLines.push(createTableLine(summary.provider, summary, status));

    for (const conflictCopyPath of summary.conflictCopyPaths) {
      conflictCopyLines.push(`New data written after packing was kept at ${conflictCopyPath}`);
    }
  }

  return [
    'Unpack all providers',
    '',
    `Mode: ${modeLabel}`,
    `Vault: ${report.vaultPath}`,
    applyNotice,
    '',
    'Provider   Archived  Restored  Present  Conflicts  Before     Archive    Restored   Touch  Status',
    ...providerLines,
    '--------   --------  --------  -------  ---------  ------     -------    --------   -----  ------',
    createTableLine('total', sumUnpackCounts(report.rows), totalStatus),
    ...conflictCopyLines,
  ].join('\n');
}

function createTableLine(
  provider: string,
  counts: ReturnType<typeof sumUnpackCounts>,
  status: string,
): string {
  return [
    provider.padEnd(10),
    String(counts.archivedSessions).padEnd(9),
    String(counts.restoredSessions).padEnd(9),
    String(counts.alreadyPresentSessions).padEnd(8),
    String(counts.conflictSessions).padEnd(10),
    describeBytes(counts.beforeBytes).padEnd(10),
    describeBytes(counts.archiveBytes).padEnd(10),
    describeBytes(counts.restoredBytes).padEnd(10),
    describeTouched(counts.touchedOriginals).padEnd(6),
    status,
  ].join(' ');
}
