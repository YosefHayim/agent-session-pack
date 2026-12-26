const MILLISECONDS_PER_HOUR = 60 * 60 * 1000;
const MILLISECONDS_PER_UNIT = {
  h: MILLISECONDS_PER_HOUR,
  d: 24 * MILLISECONDS_PER_HOUR,
  w: 7 * 24 * MILLISECONDS_PER_HOUR,
};
const DIGITS = '0123456789';

export const DEFAULT_COLD_AFTER = '7d';

export const DEFAULT_COLD_AFTER_MS = MILLISECONDS_PER_UNIT.w;

interface Duration {
  readonly value: number;
  readonly unit: 'h' | 'd' | 'w';
}

type ColdAgeCheck =
  | { readonly olderThanMs: number; readonly refusal: null }
  | { readonly olderThanMs: null; readonly refusal: string };

export function parseDurationMs(duration: string): number | null {
  const parsedDuration = parseDuration(duration);

  if (parsedDuration == null) {
    return null;
  }

  return convertToMilliseconds(parsedDuration);
}

export function checkColdAge(olderThan: string, isApplyRequested: boolean): ColdAgeCheck {
  const olderThanMs = parseDurationMs(olderThan);

  if (olderThanMs == null) {
    return {
      olderThanMs: null,
      refusal: `Invalid cold age "${olderThan}". Use a whole number followed by h, d or w, such as 12h, 7d or 2w.`,
    };
  }

  // A session touched within the last hour may still be open in its agent, so --apply never packs it.
  if (isApplyRequested && olderThanMs < MILLISECONDS_PER_HOUR) {
    return {
      olderThanMs: null,
      refusal: `Refusing to pack sessions newer than 1h (cold age ${olderThan}). Use 1h or more with --apply.`,
    };
  }

  return { olderThanMs, refusal: null };
}

// The "safer" age is twice as old and the "broader" age about half. A zero or unreadable age has neither.
export function findSaferAndBroaderAges(olderThan: string) {
  const duration = parseDuration(olderThan);

  if (duration == null || duration.value == 0) {
    return null;
  }

  const doubledDuration = { value: duration.value * 2, unit: duration.unit };
  const halvedDuration = halveDuration(duration);

  return {
    safer: describeAge(doubledDuration),
    broader: describeAge(halvedDuration),
  };
}

// Reads a whole number followed by one unit letter, such as 12h, 7d or 2w.
function parseDuration(duration: string): Duration | null {
  const digits = duration.slice(0, -1);
  const unit = duration.slice(-1);

  if (unit != 'h' && unit != 'd' && unit != 'w') {
    return null;
  }

  const hasOnlyDigits = Array.from(digits).every(function isDigit(character) {
    return DIGITS.includes(character);
  });

  if (digits.length == 0 || !hasOnlyDigits) {
    return null;
  }

  return { value: Number(digits), unit };
}

function halveDuration(duration: Duration): Duration {
  if (duration.unit == 'd' && duration.value <= 1) {
    return { value: 12, unit: 'h' };
  }

  if (duration.unit == 'w' && duration.value <= 1) {
    return { value: 3, unit: 'd' };
  }

  return { value: Math.floor(duration.value / 2), unit: duration.unit };
}

function convertToMilliseconds(duration: Duration): number {
  return duration.value * MILLISECONDS_PER_UNIT[duration.unit];
}

function describeAge(duration: Duration) {
  return {
    olderThan: `${duration.value}${duration.unit}`,
    olderThanMs: convertToMilliseconds(duration),
  };
}
