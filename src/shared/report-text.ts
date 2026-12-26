const MAX_TITLE_PREVIEW_LENGTH = 96;
const TITLE_ELLIPSIS = '...';

// Unicode control characters are the codes below the space, plus DEL and the C1 codes.
const SPACE_CODE = 32;
const DELETE_CODE = 127;
const LAST_C1_CONTROL_CODE = 159;

export function describeTouched(touched: boolean): string {
  if (touched) {
    return 'yes';
  }

  return 'no';
}

export function describeStatus(status: string, reason: string | undefined): string {
  if (reason == null) {
    return status;
  }

  return `${status} (${reason})`;
}

// A manifest file name or field can hold any character. Escape codes printed as they are could
// change what the terminal shows, so they are removed first.
export function removeTerminalControlCharacters(message: string): string {
  let printableMessage = '';

  for (const character of message) {
    const code = character.charCodeAt(0);
    const isControlCharacter =
      code < SPACE_CODE || (code >= DELETE_CODE && code <= LAST_C1_CONTROL_CODE);

    if (isControlCharacter == false) {
      printableMessage += character;
    }
  }

  return printableMessage;
}

export function createTitlePreview(title: string): string {
  const singleLineTitle = collapseWhitespace(title);

  if (singleLineTitle.length <= MAX_TITLE_PREVIEW_LENGTH) {
    return singleLineTitle;
  }

  const shortenedTitle = singleLineTitle.slice(0, MAX_TITLE_PREVIEW_LENGTH - TITLE_ELLIPSIS.length);

  return `${shortenedTitle}${TITLE_ELLIPSIS}`;
}

// Turns every run of spaces, tabs and newlines into one space, with none at the ends.
function collapseWhitespace(title: string): string {
  let spacedTitle = '';

  for (const character of title) {
    if (character.trim() == '') {
      spacedTitle += ' ';
    } else {
      spacedTitle += character;
    }
  }

  const words = spacedTitle.split(' ').filter(function hasLetters(word) {
    return word.length > 0;
  });

  return words.join(' ');
}
