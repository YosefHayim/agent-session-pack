import { checkColdAge } from '../pack/duration.js';
import { packProviderSessions } from '../pack/sessions.js';
import { allProviders } from '../providers/all.js';
import type { ProviderAdapter, ProviderId } from '../providers/types.js';
import type { SetupSettings } from '../setup/settings.js';
import type { CompressionAdapter } from '../vault/compression.js';

interface ClosePackRequest {
  readonly packOnAgentExit: boolean | undefined;
  readonly modifiedAt: Date;
  readonly now: Date;
  readonly coldAfterMs: number;
}

export function decideClosePack(request: ClosePackRequest) {
  if (request.packOnAgentExit != true) {
    return { shouldPack: false };
  }

  const coldBeforeMs = request.now.getTime() - request.coldAfterMs;

  if (request.modifiedAt.getTime() >= coldBeforeMs) {
    return { shouldPack: false };
  }

  return { shouldPack: true };
}

interface PackColdSessionsOnCloseRequest {
  readonly home: string;
  readonly provider: ProviderId | null;
  readonly settings: SetupSettings | null;
  readonly now: Date;
  readonly compression: CompressionAdapter;
  readonly providers?: ReadonlyArray<ProviderAdapter>;
}

export async function packColdSessionsOnClose(
  request: PackColdSessionsOnCloseRequest,
): Promise<void> {
  const settings = request.settings;

  if (settings == null) {
    return;
  }

  const coldAgeCheck = checkColdAge(settings.coldAfter, true);

  if (coldAgeCheck.refusal != null) {
    process.stderr.write(`agent-session-pack: skipped packing on exit. ${coldAgeCheck.refusal}\n`);
    return;
  }

  if (settings.packOnAgentExit != true) {
    return;
  }

  let providers = request.providers;

  if (providers == null) {
    providers = allProviders.filter(function isArchiveProviderThatClosed(provider) {
      const isClosedProvider = request.provider == null || provider.id == request.provider;

      return provider.mode == 'archive' && isClosedProvider;
    });
  }

  try {
    await packProviderSessions({
      home: request.home,
      vaultPath: settings.vaultPath,
      providers,
      olderThan: settings.coldAfter,
      olderThanMs: coldAgeCheck.olderThanMs,
      now: request.now,
      apply: true,
      compression: request.compression,
    });
  } catch (error) {
    console.error({ provider: request.provider, error });
  }
}
