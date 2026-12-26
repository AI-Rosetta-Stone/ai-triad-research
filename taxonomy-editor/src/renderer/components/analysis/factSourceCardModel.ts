// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1746: the model behind a fact's source card (docs/ux/fact-source-card.md). Pure: no React, no bridge.

import type { SourceReference, SourceCardMeta } from '@lib/sourceIndex/types';
import { safeExternalUrl } from '../policy/SourceCard';

/** The one search engine for "Search for it" (t/1746#1: a config constant, never model-generated). */
export const SOURCE_SEARCH_URL = 'https://www.google.com/search?q=';

export interface FactSourceView {
  title: string;
  /** true when the title is the slug fallback (no metadata resolved). */
  titleIsSlug: boolean;
  authors: string[];
  date: string;
  type: string;
  summary: string | null;
  /** A valid http(s) URL, else null. */
  url: string | null;
  /** A URL was stored but is not http(s), so it was dropped (logged by the card). */
  urlRejected: boolean;
}

export interface NodeSourcesData { sources: SourceReference[]; cards: Record<string, SourceCardMeta> }

const humanizeSlug = (slug: string): string => slug.replace(/-+/g, ' ').trim();

const clean = (v: string | null | undefined): string => (v ?? '').trim();

/** The first non-empty of the given strings, or ''. */
const firstText = (...vs: Array<string | null | undefined>): string => vs.map(clean).find(Boolean) ?? '';

/** The first stored URL that is http(s); `urlRejected` when some URL was stored but none passed. */
function pickUrl(...urls: Array<string | null | undefined>): { url: string | null; urlRejected: boolean } {
  const stored = urls.map(clean).filter(Boolean);
  const url = stored.map(safeExternalUrl).find(Boolean) ?? null;
  return { url, urlRejected: !url && stored.length > 0 };
}

function findCard(docId: string, data: NodeSourcesData | null): { ref?: SourceReference; card?: SourceCardMeta } {
  const ref = data?.sources.find(s => s.docId === docId || s.canonicalDocId === docId);
  return { ref, card: ref ? data?.cards[ref.canonicalDocId] : undefined };
}

/** Join a fact's doc_id to its card (via canonicalDocId); a doc the node's index lacks gets the slug fallback. */
export function buildFactSourceView(docId: string, data: NodeSourcesData | null): FactSourceView {
  const { ref, card } = findCard(docId, data);
  const title = firstText(card?.title, ref?.title);
  return {
    title: title || docId,
    titleIsSlug: !title,
    authors: (card?.authors ?? []).map(clean).filter(Boolean),
    date: firstText(card?.datePublished, ref?.datePublished),
    type: clean(ref?.sourceType),
    summary: firstText(card?.oneLiner) || null,
    ...pickUrl(card?.url, ref?.url),
  };
}

/** `"{title}" {first author}`; with no title the slug with hyphens as spaces (spec §3). */
export function searchUrlFor(view: Pick<FactSourceView, 'title' | 'titleIsSlug' | 'authors'>): string {
  const q = view.titleIsSlug
    ? humanizeSlug(view.title)
    : [`"${view.title}"`, view.authors[0]].filter(Boolean).join(' ');
  return SOURCE_SEARCH_URL + encodeURIComponent(q);
}

/** `a, b, c +N more`; the full list is for the title attribute. */
export function authorsLabel(authors: string[]): string {
  if (authors.length <= 3) return authors.join(', ');
  return `${authors.slice(0, 3).join(', ')} +${authors.length - 3} more`;
}
