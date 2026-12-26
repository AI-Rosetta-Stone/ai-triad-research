// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1168 (TL decision t/1107#13): what a grounded-search call falls back to when Gemini's grounded-search QUOTA is spent on every key,
// and how that degradation is made observable. Split out of aiBackends.ts (max-lines). Takes its generate function as a parameter so it
// never imports aiBackends (no cycle).

import { tavilySearch, buildSearchAugmentedPrompt } from '../../../../lib/search/tavily.js';
import type { GroundingCitation } from '../../../../lib/ai-client/index.js';
import { getApiKey } from '../config.js';
import { log } from '../logger.js';
import { isAnonymousUser } from '../security/userContext.js';
import type { GroundingQuotaError } from './providerErrors.js';

/** Where a search result's grounding came from: Google's own grounding, Tavily results folded into the prompt, or none. */
export type GroundingSource = 'google' | 'tavily' | 'none';
export interface SearchResult { text: string; searchQueries?: string[]; citations?: GroundingCitation[]; grounding?: GroundingSource }
type Generate = (prompt: string) => Promise<{ text: string }>;

/** The longest query Tavily is asked (t/3523). */
export const SEARCH_QUERY_MAX_CHARS = 400;

// How many grounded-search calls degraded off Gemini grounding, by what they degraded to (per process; /health reads it).
const fallbacks = { tavily: 0, none: 0 };
export function getGroundingFallbackCounts(): { tavily: number; none: number } { return { ...fallbacks }; }
export function _resetGroundingFallbackCountsForTest(): void { fallbacks.tavily = 0; fallbacks.none = 0; }

/** Tavily search folded into the prompt, then plain generation: the non-Gemini search path, and the fallback when Gemini's grounding quota is spent. */
export async function generateWithTavilySearch(prompt: string, model: string, tavilyKey: string, generate: Generate, query?: string): Promise<SearchResult> {
  // t/3523: the caller's own query (a claim), or the start of the prompt when it gives none.
  const searchQuery = (query || prompt).slice(0, SEARCH_QUERY_MAX_CHARS);
  log.api.info({ model, queryLength: searchQuery.length }, 'Tavily search');
  const searchResult = await tavilySearch(searchQuery, tavilyKey, { maxResults: 5, includeAnswer: true, searchDepth: 'basic' });
  const { augmentedPrompt, searchQueries, citations: searchCitations } = buildSearchAugmentedPrompt(prompt, searchResult);
  const { text } = await generate(augmentedPrompt);
  const citations: GroundingCitation[] = searchCitations.map(c => ({ uri: c.uri, title: c.title, segments: [] }));
  return {
    text,
    searchQueries: searchQueries.length ? searchQueries : undefined,
    citations: citations.length ? citations : undefined,
    grounding: 'tavily',
  };
}

/** Gemini's grounded-search quota is spent on every key: degrade, observably (WARN with the reason, a counter, the result's `grounding`).
 *  Tavily when configured AND the caller is signed in, otherwise plain generation with the search omitted. An ANONYMOUS visitor's prompt never goes to
 *  Tavily on this path (TL, t/1107#14: a new third party for anonymous text, and the app has no privacy notice); isAnonymousUser() is true with no request context. */
export async function degradeGroundedSearch(err: GroundingQuotaError, prompt: string, model: string, generate: Generate, query?: string): Promise<SearchResult> {
  const anonymous = isAnonymousUser();
  const tavilyKey = anonymous ? null : await getApiKey('tavily');
  fallbacks[tavilyKey ? 'tavily' : 'none']++;
  log.api.warn({ model, fallback: tavilyKey ? 'tavily' : 'none', anonymous, retry_after_ms: err.retryAfterMs, provider_detail: err.providerDetail },
    'generateTextWithSearch: Gemini grounded-search quota spent — falling back to ' + (tavilyKey ? 'Tavily search' : 'plain generation (search omitted)'));
  if (tavilyKey) return generateWithTavilySearch(prompt, model, tavilyKey, generate, query);
  return { text: (await generate(prompt)).text, grounding: 'none' };
}
