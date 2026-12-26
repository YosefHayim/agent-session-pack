import type { DiscoveredSession } from '../providers/types.js';
import { createTitlePreview, removeTerminalControlCharacters } from '../shared/report-text.js';
import type { ScanReport } from './stores.js';

export function createHumanScan(report: ScanReport): string {
  if (report.sessions.length == 0) {
    return 'No sessions found.';
  }

  const sessionLines = report.sessions.map(createSessionLine);

  return [
    'Found sessions',
    '',
    'Provider   Date         Size       Status   Name   Path',
    ...sessionLines,
  ].join('\n');
}

function createSessionLine(session: DiscoveredSession): string {
  const provider = session.provider.padEnd(10);
  // The first 10 characters of an ISO time are the date.
  const date = session.modifiedAt.toISOString().slice(0, 10);
  const size = `${session.sizeBytes} B`.padEnd(10);
  const status = (session.status ?? 'live').padEnd(8);
  const title = createTitlePreview(session.title);
  const line = `${provider} ${date}   ${size} ${status} ${title}   ${session.originalPath}`;

  return removeTerminalControlCharacters(line);
}
