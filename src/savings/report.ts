import {
  calculateSavedPercent,
  describeBytes,
  describeOptionalBytes,
  describeOptionalPercent,
} from '../shared/byte-text.js';
import { describeTouched } from '../shared/report-text.js';
import type { LocalEvidenceReport } from './evidence.js';

const MISSING_LABEL = '-';

type ProviderEvidence = LocalEvidenceReport['evidence'][number];

export function createHumanEvidenceReport(report: LocalEvidenceReport): string {
  if (report.evidence.length == 0) {
    return [
      'Local evidence',
      '',
      'No eligible sessions found.',
      `Work root: ${report.workRoot}`,
    ].join('\n');
  }

  const providerLines = report.evidence.map(createEvidenceLine);
  const touchedOriginals = report.evidence.some(function isOriginalTouched(providerEvidence) {
    return providerEvidence.originalTouched;
  });
  const touchedLabel = describeTouched(touchedOriginals);

  return [
    'Local evidence',
    '',
    'Copies only. Real session files are not modified.',
    'One eligible source per provider is copied and measured.',
    'Proof bytes are not a whole-store estimate.',
    '',
    'Provider      Discovered  Samples  Mode         Proof before  Proof after  Saved    Exact   Touched',
    ...providerLines,
    '------------- -----------  -------- ----------- ------------- ------------ -------- ------- -------',
    createTotalLine(report.evidence),
    '',
    `Original sessions touched: ${touchedLabel}`,
    `Work root: ${report.workRoot}`,
  ].join('\n');
}

function createEvidenceLine(providerEvidence: ProviderEvidence): string {
  return createTableLine({
    provider: providerEvidence.provider,
    discovered: String(providerEvidence.foundSessions),
    samples: String(providerEvidence.sampledSources),
    mode: providerEvidence.mode,
    before: describeOptionalBytes(providerEvidence.sourceBytes, MISSING_LABEL),
    after: describeOptionalBytes(providerEvidence.archiveBytes, MISSING_LABEL),
    saved: describeOptionalPercent(providerEvidence.savedPercent, MISSING_LABEL),
    exact: describeByteExact(providerEvidence.byteExact),
    touched: describeTouched(providerEvidence.originalTouched),
  });
}

function createTotalLine(evidence: ReadonlyArray<ProviderEvidence>): string {
  let foundSessions = 0;
  let sampledSources = 0;
  let sourceBytes = 0;
  let archiveBytes = 0;
  let isAnyOriginalTouched = false;

  for (const providerEvidence of evidence) {
    foundSessions += providerEvidence.foundSessions;
    sampledSources += providerEvidence.sampledSources;
    sourceBytes += providerEvidence.sourceBytes ?? 0;
    archiveBytes += providerEvidence.archiveBytes ?? 0;

    if (providerEvidence.originalTouched) {
      isAnyOriginalTouched = true;
    }
  }

  let before = MISSING_LABEL;
  let after = MISSING_LABEL;
  let saved = MISSING_LABEL;

  if (sampledSources > 0) {
    const savedPercent = calculateSavedPercent(sourceBytes, archiveBytes);
    before = describeBytes(sourceBytes);
    after = describeBytes(archiveBytes);
    saved = describeOptionalPercent(savedPercent, MISSING_LABEL);
  }

  return createTableLine({
    provider: 'sample total',
    discovered: String(foundSessions),
    samples: String(sampledSources),
    mode: '',
    before,
    after,
    saved,
    exact: '',
    touched: describeTouched(isAnyOriginalTouched),
  });
}

function createTableLine(cells: {
  readonly provider: string;
  readonly discovered: string;
  readonly samples: string;
  readonly mode: string;
  readonly before: string;
  readonly after: string;
  readonly saved: string;
  readonly exact: string;
  readonly touched: string;
}): string {
  return [
    cells.provider.padEnd(13),
    cells.discovered.padEnd(11),
    cells.samples.padEnd(8),
    cells.mode.padEnd(12),
    cells.before.padEnd(13),
    cells.after.padEnd(12),
    cells.saved.padEnd(8),
    cells.exact.padEnd(7),
    cells.touched,
  ].join(' ');
}

function describeByteExact(byteExact: boolean | undefined): string {
  if (byteExact == null) {
    return MISSING_LABEL;
  }

  if (byteExact) {
    return 'yes';
  }

  return 'no';
}
