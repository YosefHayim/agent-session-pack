import { claudeCodeProvider } from './claude.js';
import { codexProvider } from './codex.js';
import { cursorProvider } from './cursor.js';
import { devinProvider } from './devin.js';
import { geminiProvider } from './gemini.js';
import { grokProvider } from './grok.js';
import { kimiProvider } from './kimi.js';
import { kiroProvider } from './kiro.js';
import { opencodeProvider } from './opencode.js';
import {
  type ProviderAdapter,
  type ProviderId,
  readProviderId,
  type SessionStore,
} from './types.js';

export const allProviders: ReadonlyArray<ProviderAdapter> = [
  codexProvider,
  claudeCodeProvider,
  kiroProvider,
  grokProvider,
  kimiProvider,
  opencodeProvider,
  geminiProvider,
  cursorProvider,
  devinProvider,
];

export function parseOptionalProvider(provider: string | undefined): ProviderId | undefined {
  if (provider == null) {
    return undefined;
  }

  return readProviderId(provider) ?? undefined;
}

export function selectProviders(
  provider: string | undefined,
  providersOverride?: ReadonlyArray<ProviderAdapter>,
) {
  if (providersOverride != null) {
    return { providers: providersOverride, isProviderUnknown: false };
  }

  if (provider == null) {
    return { providers: allProviders, isProviderUnknown: false };
  }

  const providerId = parseOptionalProvider(provider);

  if (providerId == null) {
    process.stderr.write(`Unknown provider: ${provider}\n`);
    return { providers: [], isProviderUnknown: true };
  }

  const matchingProviders = allProviders.filter(function hasRequestedId(adapter) {
    return adapter.id == providerId;
  });

  return { providers: matchingProviders, isProviderUnknown: false };
}

export function listDefaultSessionStores(
  providers: ReadonlyArray<ProviderAdapter>,
  home: string,
): SessionStore[] {
  const stores: SessionStore[] = [];

  for (const provider of providers) {
    for (const path of provider.defaultRoots(home)) {
      stores.push({ provider: provider.id, path });
    }
  }

  return stores;
}
