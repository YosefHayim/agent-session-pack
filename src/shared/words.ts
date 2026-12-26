const LETTERS_AND_DIGITS = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function splitIntoWords(sentence: string): ReadonlyArray<string> {
  let spacedSentence = '';

  for (const character of sentence.toLowerCase()) {
    if (LETTERS_AND_DIGITS.includes(character)) {
      spacedSentence += character;
    } else {
      spacedSentence += ' ';
    }
  }

  return spacedSentence.split(' ').filter(function hasLetters(word) {
    return word.length > 0;
  });
}
