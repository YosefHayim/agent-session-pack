import { selectProviders } from '../providers/all.js';
import type { ProviderAdapter } from '../providers/types.js';
import { findVaultPath } from '../setup/settings.js';
import { describeBytes } from '../shared/byte-text.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { createTitlePreview, removeTerminalControlCharacters } from '../shared/report-text.js';
import {
  findVaultSessionStatus,
  listVaultSessionManifests,
  type SessionManifest,
  type VaultSessionStatus,
} from '../vault/manifest.js';

interface VaultSession extends SessionManifest {
  readonly status: VaultSessionStatus;
}

export async function runListCommand(flags: {
  readonly home?: string;
  readonly json?: boolean;
  readonly provider?: string;
}): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  const { providers, isProviderUnknown } = selectProviders(flags.provider);

  if (isProviderUnknown) {
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const vaultPath = await findVaultPath(home);
  const vaultSessions = await listVaultSessions(vaultPath, providers);

  if (flags.json == true) {
    const listReport = { command: 'list', vaultPath, sessions: vaultSessions };
    process.stdout.write(`${JSON.stringify(listReport, null, 2)}\n`);
    return { exitCode: EXIT_CODES.success };
  }

  if (vaultSessions.length == 0) {
    process.stdout.write(`No packed sessions in ${vaultPath}.\n`);
    return { exitCode: EXIT_CODES.success };
  }

  const sessionLines = vaultSessions.map(createVaultSessionLine);
  const lines = [
    `Sessions in ${vaultPath}`,
    '',
    'Provider   Packed on    Size       Status     Name   Path',
    ...sessionLines,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  return { exitCode: EXIT_CODES.success };
}

async function listVaultSessions(
  vaultPath: string,
  providers: ReadonlyArray<ProviderAdapter>,
): Promise<ReadonlyArray<VaultSession>> {
  const manifests = await listVaultSessionManifests(vaultPath);
  const selectedManifests = manifests.filter(function isFromSelectedProvider(manifest) {
    return providers.some(function hasSameId(provider) {
      return provider.id == manifest.provider;
    });
  });
  const vaultSessions: VaultSession[] = [];

  for (const manifest of selectedManifests) {
    const status = await findVaultSessionStatus(manifest);
    vaultSessions.push({ ...manifest, status });
  }

  return vaultSessions;
}

function createVaultSessionLine(vaultSession: VaultSession): string {
  const provider = vaultSession.provider.padEnd(10);
  // The first 10 characters of an ISO time are the date.
  const packedDate = vaultSession.archivedAt.slice(0, 10);
  const size = describeBytes(vaultSession.sourceBytes).padEnd(10);
  const status = vaultSession.status.padEnd(10);
  const title = createTitlePreview(vaultSession.title);
  const line = `${provider} ${packedDate}   ${size} ${status} ${title}   ${vaultSession.originalPath}`;

  return removeTerminalControlCharacters(line);
}
