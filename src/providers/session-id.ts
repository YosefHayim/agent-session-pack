import { basename, extname } from 'node:path';

const HEX_DIGITS = '0123456789abcdefABCDEF';
const WORD_CHARACTERS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_';

// A UUID looks like 123e4567-e89b-12d3-a456-426614174000.
const UUID_GROUP_LENGTHS = '8-4-4-4-12';
const UUID_LENGTH = 36;
const SHORTEST_LONG_HEX_ID_LENGTH = 26;

export function readSessionIdFromPath(path: string): string {
  const fileName = basename(path, extname(path));

  return findFirstUuid(fileName) ?? fileName;
}

export function findFirstUuid(text: string): string | null {
  const characters = text.split('');

  // A UUID can start at any character, so each position is tried in turn.
  for (const position of characters.keys()) {
    const candidate = text.slice(position, position + UUID_LENGTH);

    if (isUuid(candidate)) {
      return candidate;
    }
  }

  return null;
}

// Finds every UUID or long hex id that stands alone, not glued to letters, digits or "_".
export function findSessionIdsInText(text: string): ReadonlyArray<string> {
  const characters = text.split('');
  const sessionIds: string[] = [];
  let nextUnreadPosition = 0;

  for (const position of characters.keys()) {
    const characterBefore = text.charAt(position - 1);

    if (position < nextUnreadPosition || isWordCharacter(characterBefore)) {
      continue;
    }

    let sessionId = readStandaloneUuid(text, position);

    if (sessionId == null) {
      sessionId = readStandaloneLongHexId(text, position);
    }

    if (sessionId != null) {
      sessionIds.push(sessionId);
      nextUnreadPosition = position + sessionId.length;
    }
  }

  return sessionIds;
}

function readStandaloneUuid(text: string, position: number): string | null {
  const candidate = text.slice(position, position + UUID_LENGTH);
  const characterAfter = text.charAt(position + UUID_LENGTH);

  if (isUuid(candidate) && !isWordCharacter(characterAfter)) {
    return candidate;
  }

  return null;
}

function readStandaloneLongHexId(text: string, position: number): string | null {
  let end = position;

  while (isHexDigit(text.charAt(end))) {
    end += 1;
  }

  if (end - position < SHORTEST_LONG_HEX_ID_LENGTH || isWordCharacter(text.charAt(end))) {
    return null;
  }

  return text.slice(position, end);
}

function isUuid(candidate: string): boolean {
  const groups = candidate.split('-');
  const groupLengths = groups.map(function countCharacters(group) {
    return group.length;
  });

  if (groupLengths.join('-') != UUID_GROUP_LENGTHS) {
    return false;
  }

  return groups.join('').split('').every(isHexDigit);
}

// charAt() gives an empty string past either end of a text, and every string "includes" that.
function isHexDigit(character: string): boolean {
  return character != '' && HEX_DIGITS.includes(character);
}

function isWordCharacter(character: string): boolean {
  return character != '' && WORD_CHARACTERS.includes(character);
}
