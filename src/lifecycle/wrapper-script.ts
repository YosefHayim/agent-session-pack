interface WrapperScriptRequest {
  readonly provider: string;
  readonly cliEntrypoint: string;
  readonly binPath: string;
  readonly nodePath: string;
}

// Single quotes stop bash from expanding anything inside a path; a single quote itself is written as '\\''.
export function quoteForBash(word: string): string {
  const escapedWord = word.replaceAll("'", "'\\''");

  return `'${escapedWord}'`;
}

export function createWrapperScript(request: WrapperScriptRequest): string {
  return `#!/usr/bin/env bash
# agent-session-pack lifecycle wrapper for ${request.provider}
# Preflight-restores packed sessions, then execs the real provider binary.
set -euo pipefail
WRAPPER_DIR=${quoteForBash(request.binPath)}
PROVIDER=${quoteForBash(request.provider)}
CLI_ENTRY=${quoteForBash(request.cliEntrypoint)}
NODE_BIN=${quoteForBash(request.nodePath)}

# Drop this wrapper dir from PATH so we find the real binary.
FILTERED_PATH=""
IFS=':' read -r -a PATH_PARTS <<< "\${PATH}"
for part in "\${PATH_PARTS[@]}"; do
  if [ "$part" = "$WRAPPER_DIR" ]; then
    continue
  fi
  if [ -z "$FILTERED_PATH" ]; then
    FILTERED_PATH="$part"
  else
    FILTERED_PATH="$FILTERED_PATH:$part"
  fi
done
export PATH="$FILTERED_PATH"

REAL_BIN="$(command -v "$PROVIDER" || true)"
if [ -z "$REAL_BIN" ]; then
  echo "agent-session-pack wrapper: real '$PROVIDER' binary not found on PATH" >&2
  exit 127
fi

# Best-effort auto-restore of any session ids present in argv. Errors stay visible on stderr.
if [ -x "$NODE_BIN" ]; then
  "$NODE_BIN" "$CLI_ENTRY" preflight --provider "$PROVIDER" -- "$@" >/dev/null || echo "agent-session-pack wrapper: preflight restore failed; starting $PROVIDER anyway" >&2
fi

# Follow the provider process and materialize GUI-opened stubs (no session id in argv).
if [ -x "$NODE_BIN" ]; then
  exec "$NODE_BIN" "$CLI_ENTRY" watch --provider "$PROVIDER" -- "$REAL_BIN" "$@"
fi

exec "$REAL_BIN" "$@"
`;
}
