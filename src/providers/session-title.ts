import { Buffer } from 'node:buffer';
import { createReadStream } from 'node:fs';
import { basename, extname } from 'node:path';
import { splitIntoWords } from '../shared/words.js';
import { isJsonObject } from './json.js';

const BYTES_PER_KIBIBYTE = 1024;
const TITLE_SEARCH_LIMIT_BYTES = BYTES_PER_KIBIBYTE * BYTES_PER_KIBIBYTE;

export function slugifyTitle(title: string): string {
  const slug = splitIntoWords(title).join('-');

  if (slug.length == 0) {
    return 'untitled-session';
  }

  return slug;
}

export async function readSessionTitle(path: string): Promise<string> {
  const fileNameTitle = basename(path, extname(path));

  try {
    let unfinishedLine = '';
    let bytesRead = 0;
    const stream = createReadStream(path, {
      encoding: 'utf8',
      highWaterMark: 64 * BYTES_PER_KIBIBYTE,
    });

    for await (const chunk of stream) {
      const chunkText = String(chunk);
      bytesRead += Buffer.byteLength(chunkText, 'utf8');

      // A Windows line break leaves "\r" at the end of a line, which JSON.parse ignores.
      const lines = `${unfinishedLine}${chunkText}`.split('\n');
      unfinishedLine = lines.pop() ?? '';

      for (const line of lines) {
        const title = readTitleFromJsonlLine(line);

        if (title.length > 0) {
          return title;
        }
      }

      if (bytesRead >= TITLE_SEARCH_LIMIT_BYTES) {
        return fileNameTitle;
      }
    }

    const lastLineTitle = readTitleFromJsonlLine(unfinishedLine);

    if (lastLineTitle.length > 0) {
      return lastLineTitle;
    }

    return fileNameTitle;
  } catch (error) {
    throw new Error(`Could not read session title ${path}`, { cause: error });
  }
}

// Returns an empty string when the line is not a user message with text.
function readTitleFromJsonlLine(line: string): string {
  try {
    const event: unknown = JSON.parse(line);

    if (!isJsonObject(event) || event.type != 'user') {
      return '';
    }

    if (typeof event.text == 'string') {
      return event.text;
    }

    const message = event.message;

    if (isJsonObject(message) && typeof message.content == 'string') {
      return message.content;
    }

    return '';
  } catch {
    return '';
  }
}
