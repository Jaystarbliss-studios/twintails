import type {
  NovelChapterMeta,
  NovelProvider,
  NovelSearchResult,
  NovelSourceSummary,
  ResolvedNovelChaptersResponse,
  ScrapedNovelChapter,
} from '../types.ts';
import { allNovelFullProvider } from './allNovelFullProvider.ts';
import { novelsPlProvider } from './novelsPlProvider.ts';
import { novelFireProvider } from './novelFireProvider.ts';
import { readNovelFullProvider } from './readNovelFullProvider.ts';
import {
  assertAllowedNovelUrl,
  buildSearchTitleCandidates,
  normalizeComparableTitle,
  scoreNovelTitleMatch,
} from './shared.ts';

export const NOVEL_PROVIDERS: NovelProvider[] = [
  allNovelFullProvider,
  novelsPlProvider,
  novelFireProvider,
  readNovelFullProvider,
];

const PROVIDER_MAP = new Map<string, NovelProvider>(
  NOVEL_PROVIDERS.map((p) => [p.id, p])
);

const CHAPTERS_CACHE_TTL_MS = 10 * 60 * 1000;
const CONTENT_CACHE_TTL_MS = 15 * 60 * 1000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const chaptersCache = new Map<string, CacheEntry<ResolvedNovelChaptersResponse>>();
const contentCache = new Map<string, CacheEntry<ScrapedNovelChapter>>();

function getCached<T>(cache: Map<string, CacheEntry<T>>, key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
  value: T,
  ttlMs: number
): void {
  if (cache.size > 200) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export function listNovelSources(): NovelSourceSummary[] {
  return NOVEL_PROVIDERS.map((p) => ({
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
  }));
}

export function getNovelProvider(sourceId: string | undefined): NovelProvider | null {
  if (!sourceId) return null;
  return PROVIDER_MAP.get(sourceId.trim().toLowerCase()) || null;
}

export function findProviderForChapterUrl(chapterUrl: string): NovelProvider | null {
  let parsed: URL;
  try {
    parsed = new URL(chapterUrl);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  for (const provider of NOVEL_PROVIDERS) {
    if (
      provider.allowedHosts.some(
        (allowed) => host === allowed.toLowerCase() || host.endsWith(`.${allowed.toLowerCase()}`)
      )
    ) {
      return provider;
    }
  }
  return null;
}

async function searchBestNovelOnProvider(
  provider: NovelProvider,
  queryCandidates: string[]
): Promise<{ match: NovelSearchResult; score: number } | null> {
  let bestMatch: NovelSearchResult | null = null;
  let bestScore = 0;

  for (const query of queryCandidates.slice(0, 3)) {
    try {
      const results = await provider.search(query);
      for (const candidate of results) {
        const score = scoreNovelTitleMatch(queryCandidates, candidate.title);
        if (score > bestScore) {
          bestScore = score;
          bestMatch = candidate;
        }
      }
      // Strong match found; no need to hammer extra search queries on this provider
      if (bestScore >= 85) break;
    } catch {
      // ignore failed query and try next candidate
    }
  }

  if (!bestMatch || bestScore < 48) {
    return null;
  }
  return { match: bestMatch, score: bestScore };
}

export async function resolveNovelChapters(params: {
  title: string;
  altTitles?: string[];
  source?: string;
}): Promise<ResolvedNovelChaptersResponse> {
  const cleanTitle = String(params.title || '').trim();
  const cleanAltTitles = (params.altTitles || []).map((t) => String(t || '').trim()).filter(Boolean);
  const requestedSourceId = params.source ? String(params.source).trim().toLowerCase() : '';
  const availableSources = listNovelSources();

  if (!cleanTitle) {
    return {
      sourceUsed: null,
      sourceName: null,
      availableSources,
      novelTitleMatched: null,
      novelUrl: null,
      chapters: [],
      attemptedSources: [],
    };
  }

  const cacheKey = `${requestedSourceId || 'auto'}::${normalizeComparableTitle(cleanTitle)}`;
  const cached = getCached(chaptersCache, cacheKey);
  if (cached) return cached;

  const queryCandidates = buildSearchTitleCandidates(cleanTitle, cleanAltTitles);

  // If the user explicitly picked a specific source via the Source Switcher, query ONLY that source
  const requestedProvider = requestedSourceId ? getNovelProvider(requestedSourceId) : null;
  const providersToTry: NovelProvider[] = requestedProvider
    ? [requestedProvider]
    : NOVEL_PROVIDERS;

  const attemptedSources: string[] = [];
  const sourceDiagnostics: Record<string, string> = {};

  // Search providers in parallel so exact canonical matches (score 90-100) win over weak partial matches
  const providerSearchBudgetMs = process.env.VERCEL === '1' ? 5_200 : 12_000;
  const rankedMatches = (
    await Promise.all(
      providersToTry.map(async (provider) => {
        attemptedSources.push(provider.id);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeoutPromise = new Promise<null>((resolve) => {
            timer = setTimeout(() => {
              sourceDiagnostics[provider.id] = 'search-timeout';
              resolve(null);
            }, providerSearchBudgetMs);
          });
          const found = await Promise.race([
            searchBestNovelOnProvider(provider, queryCandidates),
            timeoutPromise,
          ]);
          if (!found) {
            if (!sourceDiagnostics[provider.id]) {
              sourceDiagnostics[provider.id] = 'no-match';
            }
            return null;
          }
          sourceDiagnostics[provider.id] = `matched:${found.score}`;
          return { provider, match: found.match, score: found.score };
        } catch (err) {
          sourceDiagnostics[provider.id] =
            err instanceof Error ? `err:${err.message.slice(0, 60)}` : 'search-error';
          return null;
        } finally {
          if (timer) clearTimeout(timer);
        }
      })
    )
  )
    .filter((item): item is { provider: NovelProvider; match: NovelSearchResult; score: number } => Boolean(item))
    .sort((a, b) => b.score - a.score);

  for (const candidate of rankedMatches) {
    try {
      const chapters: NovelChapterMeta[] = await candidate.provider.getChapters(candidate.match.url);
      if (chapters.length === 0) {
        sourceDiagnostics[candidate.provider.id] = '0-chapters';
        continue;
      }

      sourceDiagnostics[candidate.provider.id] = `ok:${chapters.length}`;
      const resolved: ResolvedNovelChaptersResponse = {
        sourceUsed: candidate.provider.id,
        sourceName: candidate.provider.name,
        availableSources,
        novelTitleMatched: candidate.match.title,
        novelUrl: candidate.match.url,
        chapters,
        attemptedSources,
        sourceDiagnostics,
      };
      setCached(chaptersCache, cacheKey, resolved, CHAPTERS_CACHE_TTL_MS);
      return resolved;
    } catch (err) {
      sourceDiagnostics[candidate.provider.id] =
        err instanceof Error ? `chapters-err:${err.message.slice(0, 60)}` : 'chapters-error';
      // Gracefully fall back to the next ranked provider
    }
  }

  return {
    sourceUsed: requestedProvider?.id || null,
    sourceName: requestedProvider?.name || null,
    availableSources,
    novelTitleMatched: null,
    novelUrl: null,
    chapters: [],
    attemptedSources,
    sourceDiagnostics,
  };
}

export async function readScrapedNovelChapter(params: {
  url: string;
  source?: string;
}): Promise<ScrapedNovelChapter> {
  const cleanUrl = String(params.url || '').trim();
  if (!cleanUrl) {
    throw new Error('Missing required chapter URL.');
  }

  const provider =
    getNovelProvider(params.source) || findProviderForChapterUrl(cleanUrl);
  if (!provider) {
    throw new Error('Unsupported or unrecognized novel source.');
  }

  // Strict SSRF + host allowlist enforcement before any network request
  const validatedUrl = await assertAllowedNovelUrl(cleanUrl, provider.allowedHosts);
  const safeUrlStr = validatedUrl.toString();

  const cacheKey = `${provider.id}::${safeUrlStr}`;
  const cached = getCached(contentCache, cacheKey);
  if (cached) return cached;

  const scraped = await provider.getChapterContent(safeUrlStr);
  const full: ScrapedNovelChapter = {
    ...scraped,
    sourceId: provider.id,
    sourceName: provider.name,
    chapterUrl: safeUrlStr,
  };

  setCached(contentCache, cacheKey, full, CONTENT_CACHE_TTL_MS);
  return full;
}
