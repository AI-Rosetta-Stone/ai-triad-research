// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/764 (docs/ux/debate-fact-check-card.md): pure helpers behind the fact-check card: the pill
// text, the finding and its fallback for old entries (§6), the points, the source links and the
// checked statement. No React, so each rule is testable on its own.

import type { FactVerdict } from '@lib/debate/types';
import { FACT_VERDICT_LABEL } from '@lib/debate/factCheckExport';
import { normalizeVerdict } from '@lib/debate/types/factVerdict';

export const NOT_COMPLETED_TEXT = "This check couldn't be completed.";
export const NO_VERDICT_TEXT = 'No verdict was recorded for this check.';

/**
 * t/3411: the check an entry stores, in the shape the card reads. A check a person asked for keeps it in `metadata.fact_check`. An
 * automatic one (`source: 'auto'`) keeps flat fields, with the model's answer in `evidence`; one scored from our own documents
 * (`source: 'evidence_qbaf'`) keeps a strength and counts. Display only: the saved entry is not changed.
 */
export function storedCheckOf(metadata: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (metadata?.fact_check) return metadata.fact_check as Record<string, unknown>;
  if (metadata?.source === 'evidence_qbaf') return ownDocumentsCheck(metadata);
  if (metadata?.source !== 'auto') return undefined;
  if (metadata.verdict === 'pending') {
    return { verdict: 'pending', finding: NOT_COMPLETED_TEXT, checked_text: metadata.claim_text, target_an_id: metadata.claim_id };
  }
  return {
    verdict: typeof metadata.verdict === 'string' ? normalizeVerdict(metadata.verdict) : undefined,
    explanation: typeof metadata.evidence === 'string' ? metadata.evidence : '',
    checked_text: metadata.claim_text,
    target_an_id: metadata.claim_id,
    web_search_used: metadata.web_search_used,
    web_search_queries: metadata.web_search_queries,
    web_search_citations: metadata.web_search_citations,
  };
}

/** The engine's own cut-offs (claimExtractionPipeline/helpers.ts, runEvidenceQbaf), which sets the claim's status from the same strength. */
function ownDocumentsVerdict(strength: unknown): FactVerdict | undefined {
  if (typeof strength !== 'number') return undefined;
  return strength >= 0.6 ? 'supported' : strength <= 0.4 ? 'disputed' : 'unverifiable';
}

export function ownDocumentsText(support: unknown, contradict: unknown): string {
  const s = typeof support === 'number' ? support : 0;
  const c = typeof contradict === 'number' ? contradict : 0;
  return `Scored from the project's documents: ${s} ${s === 1 ? 'passage supports' : 'passages support'} this claim and ${c} ${c === 1 ? 'contradicts' : 'contradict'} it.`;
}

function ownDocumentsCheck(metadata: Record<string, unknown>): Record<string, unknown> {
  return {
    verdict: ownDocumentsVerdict(metadata.computed_strength),
    finding: ownDocumentsText(metadata.support_count, metadata.contradict_count),
    checked_text: metadata.claim_text,
    target_an_id: metadata.claim_id,
  };
}

/** t/3411: a check a person asked for with no saved web source. Judged from what was saved, never from `web_search_used`, which reads
 *  true on checks with nothing to show for a search. It doesn't say no search ran: that can't be told. */
export function hasNoRecordedSources(metadata: Record<string, unknown> | undefined): boolean {
  const check = metadata?.fact_check as { web_search_citations?: unknown[] } | undefined;
  return !!check && !check.web_search_citations?.length;
}

/** The collapsed row's tag for a result with nothing outside the model behind it (t/1175, t/3411); such a card wears no verdict
 *  colour. Undefined for any other check. */
export function uncheckedTagOf(metadata: Record<string, unknown> | undefined, grounding: unknown): 'no web search' | 'no web sources' | undefined {
  if (isUnsearchedAutoCheck(metadata)) return 'no web search';
  return grounding === 'none' || hasNoRecordedSources(metadata) ? 'no web sources' : undefined;
}

/** The check the card draws. With no verdict and no text the card would be a bare pill, so it says none was recorded. */
export function cardCheckOf(metadata: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const check = storedCheckOf(metadata);
  return check?.verdict || check?.finding || check?.explanation ? check : { ...check, finding: NO_VERDICT_TEXT };
}

/** t/3411: whether the card has anything to say about a web search: not for a score from our own documents, nor a check that never finished. */
export function hasWebSearchSection(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.source !== 'evidence_qbaf' && !(metadata?.source === 'auto' && metadata.verdict === 'pending');
}

/** t/3411: an automatic check with a result and no recorded web search, so the result is the model's own answer. A check still
 *  pending has no result to qualify. An entry that records nothing about a search counts as not recorded. */
export function isUnsearchedAutoCheck(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.source === 'auto' && !metadata.fact_check && metadata.web_search_used !== true && metadata.verdict !== 'pending';
}

/** §3: the pill text, derived from the one label source the exports use (t/772), so the card and the
 *  exports can't drift. The word is always shown, so colour is never the only signal. */
export const FACT_PILL_TEXT: Record<FactVerdict | 'pending', string> = {
  supported: FACT_VERDICT_LABEL.supported.toUpperCase(),
  partially_accurate: FACT_VERDICT_LABEL.partially_accurate.toUpperCase(),
  disputed: FACT_VERDICT_LABEL.disputed.toUpperCase(),
  false: FACT_VERDICT_LABEL.false.toUpperCase(),
  unverifiable: FACT_VERDICT_LABEL.unverifiable.toUpperCase(),
  pending: 'NOT COMPLETED', // t/3411: a saved entry is never still running; 'pending' means the check failed
};

export function pillTextOf(verdict: string | undefined): string {
  if (!verdict) return 'NO VERDICT'; // t/3411 (Design): 'unknown' would read as a finding about the claim
  return (FACT_PILL_TEXT as Record<string, string>)[verdict] ?? verdict.toUpperCase();
}

/** The finding is one sentence of at most 25 words; the fallback for an old entry takes 30. */
const OLD_FINDING_MAX_WORDS = 30;

const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

/** The first sentence of `text`, or null when it has none that ends in terminal punctuation. */
function firstSentence(text: string): string | null {
  const m = text.trim().match(/^[^.!?]*[.!?](?=\s|$)/);
  return m ? m[0].trim() : null;
}

/** §6: an entry without `finding` uses the first sentence of `explanation` that isn't "This
 *  matters…" framing, if it is 30 words or fewer. Null means: show the explanation as today. */
export function fallbackFindingOf(explanation: string | undefined): string | null {
  if (!explanation) return null;
  const sentences = explanation.replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]+(?=\s|$)/g) ?? [];
  for (const raw of sentences) {
    const s = raw.trim();
    if (/^this matters\b/i.test(s)) continue;
    return wordCount(s) <= OLD_FINDING_MAX_WORDS ? s : null;
  }
  return null;
}

/** The stored fields the new card reads. All optional: an old entry has none of them. */
export interface FactCheckFindingFields {
  finding?: unknown;
  finding_points?: unknown;
  limit?: unknown;
  explanation?: string;
}

const nonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** The finding line: the stored `finding`, else the §6 fallback, else null. */
export function findingOf(fc: FactCheckFindingFields | undefined): string | null {
  if (!fc) return null;
  if (nonEmptyString(fc.finding)) return fc.finding.trim();
  return fallbackFindingOf(fc.explanation);
}

/** §1.4: the evidence bullets, at most 3, from `finding_points`; a malformed value gives none. */
export function pointsOf(fc: FactCheckFindingFields | undefined): string[] {
  if (!fc || !Array.isArray(fc.finding_points)) return [];
  return fc.finding_points.filter(nonEmptyString).map(p => p.trim()).slice(0, 3);
}

/** §1.4: the one `Limit` bullet, or null. */
export function limitOf(fc: FactCheckFindingFields | undefined): string | null {
  return fc && nonEmptyString(fc.limit) ? fc.limit.trim() : null;
}

/** §1.6: how many source links show before `· +N`. */
export const SOURCE_LINKS_SHOWN = 3;

export interface SourceLink { label: string; uri: string; title: string }

function hostOf(uri: string): string | null {
  const m = uri.match(/^[a-z][a-z0-9+.-]*:\/\/([^/:?#]+)/i);
  return m ? m[1].replace(/^www\./i, '') : null;
}

/** A grounding title that is only a domain ("nature.com") says no more than the link does. */
const looksLikeDomain = (t: string): boolean => !/\s/.test(t) && /\.[a-z]{2,}$/i.test(t);

/** §1.6 (Design, t/764): a short title when the citation has a real one, else the publisher (the
 *  domain). A title is cut at 30 characters. The year shows when the title carries one. */
export function sourceLinksOf(citations: readonly { uri: string; title: string }[]): { shown: SourceLink[]; more: number } {
  const all = citations.map(c => {
    const host = c.uri ? hostOf(c.uri) : null;
    const title = (c.title ?? '').trim();
    const short = title.length > 30 ? `${title.slice(0, 29)}…` : title;
    const label = title && !looksLikeDomain(title) ? short : host ?? short;
    return { label: label || 'Source', uri: c.uri, title: title || c.uri };
  });
  return { shown: all.slice(0, SOURCE_LINKS_SHOWN), more: Math.max(0, all.length - SOURCE_LINKS_SHOWN) };
}

/** §1.2: the checked claim in typographic quotes. */
export function quotedClaim(text: string): string {
  const t = text.trim().replace(/^["“]+|["”]+$/g, '');
  return `“${t}”`;
}

/** The line a collapsed card shows (§4): the finding, else the start of the explanation, else
 *  the checked claim. Never empty when the entry has any text. */
export function collapsedFindingOf(fc: FactCheckFindingFields & { checked_text?: string } | undefined): string {
  const f = findingOf(fc);
  if (f) return f;
  const fromExplanation = fc?.explanation ? firstSentence(fc.explanation.replace(/\s+/g, ' ')) ?? fc.explanation.trim() : '';
  return fromExplanation || (fc?.checked_text ?? '');
}
