import { type ProviderId, readProviderId } from '../providers/types.js';
import { splitIntoWords } from '../shared/words.js';
import type { SessionManifest } from '../vault/manifest.js';

export type SelectorMode = 'exact' | 'fuzzy';

export interface SessionSelectorRequest {
  readonly selector: string;
  readonly provider: ProviderId | undefined;
  readonly manifests: ReadonlyArray<SessionManifest>;
  readonly match: SelectorMode;
}

type SessionSelection =
  | { readonly status: 'found'; readonly manifest: SessionManifest }
  | { readonly status: 'not-found' }
  | { readonly status: 'ambiguous'; readonly candidates: ReadonlyArray<SessionManifest> };

export function findPackedSession(request: SessionSelectorRequest): SessionSelection {
  const { provider: providerInSelector, query } = parseSelector(request.selector);
  const provider = request.provider ?? providerInSelector;

  const providerManifests = request.manifests.filter(function isFromProvider(manifest) {
    return provider == null || manifest.provider == provider;
  });

  const matchingManifests = listMatchingManifests(query, providerManifests, request.match);
  const [firstMatch] = matchingManifests;

  if (firstMatch == null) {
    return { status: 'not-found' };
  }

  if (matchingManifests.length > 1) {
    return { status: 'ambiguous', candidates: matchingManifests };
  }

  return { status: 'found', manifest: firstMatch };
}

// A selector is a query such as "late fee", or a query for one provider such as "codex:late fee".
function parseSelector(selector: string): {
  readonly provider: ProviderId | undefined;
  readonly query: string;
} {
  const normalizedSelector = selector.trim().toLowerCase();
  const [prefix, ...queryParts] = normalizedSelector.split(':');
  const provider = readProviderId(prefix ?? '');

  if (provider == null || queryParts.length == 0) {
    return { provider: undefined, query: normalizedSelector };
  }

  return { provider, query: queryParts.join(':').trim() };
}

// Tries the strictest match first, so an exact id never competes with longer ids that share it.
function listMatchingManifests(
  query: string,
  manifests: ReadonlyArray<SessionManifest>,
  selectorMode: SelectorMode,
): ReadonlyArray<SessionManifest> {
  if (query.length == 0) {
    return [];
  }

  const exactMatches = manifests.filter(function hasExactName(manifest) {
    const sessionNames = [manifest.sessionId, manifest.slug, manifest.title];

    return sessionNames.some(function isQuery(sessionName) {
      return sessionName.toLowerCase() == query;
    });
  });

  if (exactMatches.length > 0 || selectorMode == 'exact') {
    return exactMatches;
  }

  const idPrefixMatches = manifests.filter(function hasIdPrefix(manifest) {
    return manifest.sessionId.toLowerCase().startsWith(query);
  });

  if (idPrefixMatches.length > 0) {
    return idPrefixMatches;
  }

  const words = splitIntoWords(query);

  if (words.length == 0) {
    return [];
  }

  return manifests.filter(function containsEveryWord(manifest) {
    const title = manifest.title.toLowerCase();

    return words.every(function isInSlugOrTitle(word) {
      return manifest.slug.includes(word) || title.includes(word);
    });
  });
}
