const PROVIDER_IDS = [
  'codex',
  'claude',
  'kiro',
  'cursor',
  'devin',
  'grok',
  'kimi',
  'opencode',
  'gemini',
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export type SessionOriginKind = 'file' | 'directory';

export type ProviderMode = 'archive' | 'backup-only';

export interface DiscoveredSession {
  readonly id: string;
  readonly provider: ProviderId;
  readonly title: string;
  readonly slug: string;
  readonly originalPath: string;
  readonly modifiedAt: Date;
  readonly sizeBytes: number;
  readonly sourceKind?: SessionOriginKind;
  readonly createdAt?: Date;
  readonly status?: 'live' | 'cold' | 'archived' | 'restored' | 'pinned' | 'quarantined';
  readonly archivePath?: string;
  readonly savedPercent?: number;
}

export interface SessionStore {
  readonly provider: ProviderId;
  readonly path: string;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly label: string;
  readonly mode: ProviderMode;
  readonly defaultRoots: (home: string) => ReadonlyArray<string>;
  readonly discover: (store: SessionStore) => Promise<ReadonlyArray<DiscoveredSession>>;
}

export function readProviderId(word: string): ProviderId | null {
  for (const providerId of PROVIDER_IDS) {
    if (providerId == word) {
      return providerId;
    }
  }

  return null;
}

export function readSessionOriginKind(word: string): SessionOriginKind | null {
  if (word == 'file' || word == 'directory') {
    return word;
  }

  return null;
}
