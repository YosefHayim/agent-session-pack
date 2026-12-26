import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function readPackageVersion(): string {
  const packageFilePath = fileURLToPath(new URL('../../package.json', import.meta.url));
  const packageFileText = readPackageFile(packageFilePath);
  const packageFile = parsePackageFile(packageFileText);

  if (
    typeof packageFile != 'object' ||
    packageFile == null ||
    'version' in packageFile == false ||
    typeof packageFile.version != 'string'
  ) {
    throw new Error('package.json version is missing');
  }

  return packageFile.version;
}

function readPackageFile(packageFilePath: string): string {
  try {
    return readFileSync(packageFilePath, 'utf8');
  } catch (error) {
    throw new Error(`Could not read package.json at ${packageFilePath}`, { cause: error });
  }
}

function parsePackageFile(packageFileText: string): unknown {
  try {
    return JSON.parse(packageFileText);
  } catch (error) {
    throw new Error('Could not parse package.json', { cause: error });
  }
}
