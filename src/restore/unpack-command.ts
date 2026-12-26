import {
  type InteractiveCliRequest,
  type PromptAdapter,
  runWithSpinner,
} from '../prompts/adapter.js';
import { selectProviders } from '../providers/all.js';
import type { ProviderAdapter } from '../providers/types.js';
import { createSettingsPath, findVaultPath } from '../setup/settings.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { requireHome } from '../shared/home-folder.js';
import { writeJsonReport } from '../shared/json-output.js';
import { type CompressionAdapter, createZstdCompression } from '../vault/compression.js';
import { findVaultSessionStatus, listVaultSessionManifests } from '../vault/manifest.js';
import { createDefaultVaultPath } from '../vault/paths.js';
import { unpackProviderSessions } from './unpack.js';
import { createHumanUnpackReport } from './unpack-report.js';

interface UnpackFlags {
  readonly allProviders: boolean | undefined;
  readonly apply: boolean | undefined;
  readonly json: boolean | undefined;
  readonly provider: string | undefined;
  readonly yes: boolean | undefined;
  readonly confirmed?: boolean | undefined;
  readonly compression?: CompressionAdapter | undefined;
  readonly home?: string | undefined;
  readonly providers?: ReadonlyArray<ProviderAdapter> | undefined;
  readonly vaultPath?: string | undefined;
}

export async function runUnpackCommand(flags: UnpackFlags): Promise<CommandExit> {
  const home = requireHome(flags.home);

  if (home == null) {
    return { exitCode: EXIT_CODES.failed };
  }

  const { providers, isProviderUnknown } = selectProviders(flags.provider, flags.providers);

  if (isProviderUnknown) {
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  if (flags.apply == true && flags.confirmed != true) {
    process.stderr.write(
      'Cancelled. Re-run with --apply and confirm with y to unpack sessions.\n\n',
    );
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const vaultPath = flags.vaultPath ?? (await findVaultPath(home));

  await warnAboutSessionsInDefaultVault(home, vaultPath);

  const report = await unpackProviderSessions({
    home,
    vaultPath,
    providers,
    apply: flags.apply == true,
    compression: flags.compression ?? createZstdCompression(),
  });

  if (flags.json == true) {
    writeJsonReport(report);
  } else {
    process.stdout.write(`${createHumanUnpackReport(report)}\n`);
  }

  return { exitCode: EXIT_CODES.success };
}

// Versions up to 0.5.0 always packed into the default vault, even when setup saved another folder.
async function warnAboutSessionsInDefaultVault(home: string, vaultPath: string): Promise<void> {
  const defaultVaultPath = createDefaultVaultPath(home);

  if (vaultPath == defaultVaultPath) {
    return;
  }

  let stillPackedSessions = 0;

  for (const manifest of await listVaultSessionManifests(defaultVaultPath)) {
    const status = await findVaultSessionStatus(manifest);

    if (status == 'packed') {
      stillPackedSessions += 1;
    }
  }

  if (stillPackedSessions == 0) {
    return;
  }

  process.stderr.write(
    [
      `Packed sessions still in ${defaultVaultPath}: ${stillPackedSessions}.`,
      `To restore them, set vaultPath to that folder in ${createSettingsPath(home)} and run unpack again.`,
      '',
    ].join('\n'),
  );
}

export async function runRestoreFlow(
  request: InteractiveCliRequest & { readonly prompts: PromptAdapter },
): Promise<CommandExit> {
  const { prompts } = request;

  const shouldPreview = await prompts.confirm({
    message: 'Preview archived sessions before restore?',
    initialValue: true,
  });

  if (shouldPreview != true) {
    prompts.cancel('No files changed.');
    return { exitCode: EXIT_CODES.success };
  }

  const previewExit = await runWithSpinner({
    prompts,
    startMessage: 'Scanning vault manifests...',
    stopMessage: 'Scanned vault manifests.',
    task: function previewUnpack() {
      return runUnpackCommand({
        allProviders: true,
        apply: false,
        json: false,
        provider: undefined,
        yes: false,
      });
    },
  });

  const shouldApply = await prompts.confirm({
    message: 'Restore archived sessions back to original provider paths?',
    initialValue: false,
  });

  if (shouldApply != true) {
    prompts.outro('No files changed.');
    return previewExit;
  }

  return runUnpackCommand({
    allProviders: true,
    apply: true,
    json: false,
    provider: undefined,
    yes: true,
    confirmed: true,
  });
}
