import { describeBytes } from '../shared/byte-text.js';
import type { PackPlan, PackThresholdPreview } from './plan.js';

interface PlanTableCells {
  readonly provider: string;
  readonly mode: string;
  readonly found: string;
  readonly candidates: string;
  readonly beforeBytes: number;
  readonly afterDryRunBytes: number;
  readonly cleanupBytes: number;
}

export function createHumanPackPlan(
  plan: PackPlan,
  settings: { readonly olderThan: string },
): string {
  const providerLines: string[] = [];
  let totalBeforeBytes = 0;

  for (const row of plan.rows) {
    totalBeforeBytes += row.beforeBytes;

    const providerLine = createPlanTableLine({
      provider: row.provider,
      mode: row.mode,
      found: String(row.scannedSessions),
      candidates: String(row.candidateSessions),
      beforeBytes: row.beforeBytes,
      afterDryRunBytes: row.afterDryRunBytes,
      cleanupBytes: row.cleanupBytes,
    });
    providerLines.push(providerLine);
  }

  const totalLine = createPlanTableLine({
    provider: 'total',
    mode: '',
    found: '',
    candidates: '',
    beforeBytes: totalBeforeBytes,
    afterDryRunBytes: totalBeforeBytes,
    cleanupBytes: 0,
  });

  return [
    'Pack dry run',
    '',
    `Cold threshold: ${settings.olderThan}`,
    'No files changed. Cleanup is 0 B until --apply is enabled and runs.',
    '',
    'Provider   Mode         Found   Candidates   Before     After dry-run   Cleanup',
    ...providerLines,
    '--------   ----         -----   ----------   ------     -------------   -------',
    totalLine,
    '',
    ...createThresholdPreviewBlock(plan.thresholdPreviews),
    '',
    'Backup-only providers are scanned for visibility but skipped for cleanup.',
    'Re-run with --apply to pack cold sessions.',
  ].join('\n');
}

export function createThresholdPreviewBlock(
  previews: ReadonlyArray<PackThresholdPreview>,
): ReadonlyArray<string> {
  if (previews.length == 0) {
    return [];
  }

  return [
    'What if:',
    ...previews.map(createThresholdPreviewLine),
    'Tip: use --max --dry-run to preview every archive-mode session without touching files.',
  ];
}

function createPlanTableLine(cells: PlanTableCells): string {
  const provider = cells.provider.padEnd(10);
  const mode = cells.mode.padEnd(12);
  const found = cells.found.padStart(5);
  const candidates = cells.candidates.padStart(10);
  const before = describeBytes(cells.beforeBytes).padEnd(10);
  const after = describeBytes(cells.afterDryRunBytes).padEnd(15);
  const cleanup = describeBytes(cells.cleanupBytes);

  return `${provider} ${mode} ${found}   ${candidates}   ${before} ${after} ${cleanup}`;
}

function createThresholdPreviewLine(preview: PackThresholdPreview): string {
  let label: string = preview.kind;
  let commandFlags = `--older-than ${preview.olderThan}`;

  if (preview.kind == 'max') {
    label = 'max preview';
    commandFlags = '--max --dry-run';
  }

  let sessionCount = `${preview.candidateSessions} sessions`;

  if (preview.candidateSessions == 1) {
    sessionCount = '1 session';
  }

  const sourceSize = describeBytes(preview.beforeBytes);

  return `${label.padEnd(11)} ${commandFlags.padEnd(17)} ${sessionCount.padEnd(11)} ${sourceSize} source`;
}
