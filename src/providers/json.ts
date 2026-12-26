import { readFile } from 'node:fs/promises';

export function isJsonObject(candidate: unknown): candidate is Readonly<Record<string, unknown>> {
  return typeof candidate == 'object' && candidate != null;
}

// Returns null when the file is missing or is not JSON.
export async function readDocumentFile(path: string): Promise<unknown> {
  try {
    const fileText = await readFile(path, 'utf8');
    return JSON.parse(fileText);
  } catch {
    return null;
  }
}
