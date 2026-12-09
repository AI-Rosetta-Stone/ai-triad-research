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
}

export interface NodeSourcesData { sources: SourceReference[]; cards: Record<string, SourceCardMeta> }

const humanizeSlug = (slug: string): string => slug.replace(/-+/g, ' ').trim();

/** Join a fact's doc_id to its card (via canonicalDocId); a doc the node's index lacks gets the slug fallback. */
export function buildFactSourceView(docId: string, data: NodeSourcesData | null): FactSourceView {
  const ref = data?.sources.find(s => s.docId === docId || s.canonicalDocId === docId);
  const card = ref ? data?.cards[ref.canonicalDocId] : undefined;
  const title = card?.title?.trim() || ref?.title?.trim() || '';
  return {
    title: title || docId,
    titleIsSlug: !title,
    authors: card?.authors ?? [],
    date: card?.datePublished || ref?.datePublished || '',
    type: ref?.sourceType ?? '',
    summary: card?.oneLiner?.trim() || null,
    url: safeExternalUrl(card?.url ?? ref?.url ?? null),
  };
}

/** `"{title}" {first author}`; with no title the slug with hyphens as spaces (spec §3). */
export function searchUrlFor(view: FactSourceView): string {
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
