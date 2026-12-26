import { findSessionIdsInText } from '../providers/session-id.js';

// The argument after one of these names a session.
const SESSION_FLAGS = ['--session', '--session-id', '--resume', 'resume', '-s', '--id'];

// These can also carry the session after an equals sign, such as --resume=<id>.
const INLINE_SESSION_FLAGS = ['--session', '--session-id', '--resume', '--id'];

const WORDS_THAT_ARE_NOT_SESSIONS = ['true', 'false', 'json', 'apply', 'yes', 'resume', 'session'];

const FILE_ENDINGS_THAT_ARE_NOT_SESSIONS = ['.json', '.jsonl', '.ts', '.js'];

const LINE_BREAKS = ['\n', '\r', '\u2028', '\u2029'];

export function extractSessionIdsFromArgv(argv: ReadonlyArray<string>): ReadonlyArray<string> {
  const sessionIds = new Set<string>();
  let isTakenByPreviousFlag = false;

  for (const [position, argument] of argv.entries()) {
    if (isTakenByPreviousFlag) {
      isTakenByPreviousFlag = false;
      continue;
    }

    if (SESSION_FLAGS.includes(argument)) {
      const flagValue = argv[position + 1];

      if (flagValue != null && !flagValue.startsWith('-') && !isNotSessionId(flagValue)) {
        sessionIds.add(flagValue);
      }

      isTakenByPreviousFlag = true;
      continue;
    }

    const inlineSessionId = readInlineSessionId(argument);

    if (inlineSessionId != null) {
      sessionIds.add(inlineSessionId);
      continue;
    }

    if (!argument.startsWith('-')) {
      for (const sessionId of findSessionIdsInText(argument)) {
        sessionIds.add(sessionId);
      }
    }
  }

  return [...sessionIds];
}

function readInlineSessionId(argument: string): string | null {
  const [flag, ...valueParts] = argument.split('=');
  const sessionId = valueParts.join('=');

  if (flag == null || !INLINE_SESSION_FLAGS.includes(flag.toLowerCase())) {
    return null;
  }

  const hasLineBreak = LINE_BREAKS.some(function isInValue(lineBreak) {
    return sessionId.includes(lineBreak);
  });

  if (sessionId == '' || hasLineBreak || isNotSessionId(sessionId)) {
    return null;
  }

  return sessionId;
}

function isNotSessionId(word: string): boolean {
  const lowerCaseWord = word.toLowerCase();

  if (WORDS_THAT_ARE_NOT_SESSIONS.includes(lowerCaseWord)) {
    return true;
  }

  return FILE_ENDINGS_THAT_ARE_NOT_SESSIONS.some(function isEndingOfWord(fileEnding) {
    return lowerCaseWord.endsWith(fileEnding);
  });
}
