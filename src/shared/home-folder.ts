export const HOME_NOT_SET_CANCEL_MESSAGE =
  'HOME is not set. Agent Session Pack needs HOME to resolve vault and config paths (default ~/.agent-session-pack). Set HOME in your shell. No files changed.';

export function requireHome(homeOverride?: string): string | null {
  const home = homeOverride ?? readHomeFolder();

  if (home == null) {
    process.stderr.write(
      [
        'HOME is not set.',
        '',
        'Agent Session Pack needs HOME to resolve vault and config paths under your home directory',
        '(default: ~/.agent-session-pack). Export HOME in your shell environment.',
        '',
      ].join('\n'),
    );
    return null;
  }

  return home;
}

export function readHomeFolder(): string | undefined {
  return process.env.HOME;
}
