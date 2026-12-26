const BYTES_PER_UNIT = 1024;
const UNITS_ABOVE_KILOBYTES = ['MB', 'GB', 'TB'] as const;
// From this size up, the decimal adds nothing: "512 KB", but "51.2 KB".
const SMALLEST_SIZE_WITHOUT_DECIMAL = 100;
const WHOLE_PERCENT = 100;

export function describeBytes(bytes: number): string {
  if (bytes < BYTES_PER_UNIT) {
    return `${bytes} B`;
  }

  let size = bytes / BYTES_PER_UNIT;
  let unit = 'KB';

  for (const largerUnit of UNITS_ABOVE_KILOBYTES) {
    if (size < BYTES_PER_UNIT) {
      break;
    }

    size = size / BYTES_PER_UNIT;
    unit = largerUnit;
  }

  if (size >= SMALLEST_SIZE_WITHOUT_DECIMAL) {
    return `${size.toFixed(0)} ${unit}`;
  }

  return `${size.toFixed(1)} ${unit}`;
}

export function describeOptionalBytes(bytes: number | undefined, missingLabel: string): string {
  if (bytes == null) {
    return missingLabel;
  }

  return describeBytes(bytes);
}

export function describeOptionalPercent(percent: number | undefined, missingLabel: string): string {
  if (percent == null) {
    return missingLabel;
  }

  return `${percent.toFixed(1)}%`;
}

export function calculateSavedPercent(originBytes: number, archiveBytes: number): number {
  if (originBytes == 0) {
    return 0;
  }

  const archivePercent = (archiveBytes / originBytes) * WHOLE_PERCENT;
  const savedPercent = WHOLE_PERCENT - archivePercent;

  return Number(savedPercent.toFixed(1));
}
