// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2775 (docs/ux/pilot-topic-reading-only.md section 3b): which fields of a node's sources a topic's source index does not carry, and the one note a panel says when it carries
// none of them. Pure. A missing field is never a blank and never an error: a field null for EVERY row is said once at the top, a field null for some rows is said on those rows.

import type { SourceCardMeta, SourceReference } from '../../../../../lib/sourceIndex/types';
import type { DocumentGroup } from './sourceGrouping';
import { safeExternalUrl } from './SourceCard';

export interface DocGaps { title: boolean; authors: boolean; link: boolean }

/** What one document row lacks: no title, no authors, no usable link (a null or non-http(s) address). */
export function sourceGapsOf(g: DocumentGroup<SourceReference>, card: SourceCardMeta | undefined): DocGaps {
  const title = (card?.title || g.first.title || '').trim();
  const authors = (card?.authors ?? []).filter((a) => a && a.trim());
  const link = safeExternalUrl(card ? card.url : g.first.url);
  return { title: !title, authors: authors.length === 0, link: !link };
}

/** The sentence at the top of the Sources tab, and whether the rows are then "bare" (id and quote only, no per-row notes). */
export function panelNoteOf(groups: readonly DocumentGroup<SourceReference>[], gaps: readonly DocGaps[]): { text: string; bare: boolean } | null {
  if (groups.length === 0) return null;
  const bare = gaps.every((x) => x.title && x.authors && x.link);
  const pointsMissing = groups.every((g) => g.refs.every((r) => !r.point?.trim()));
  const parts: string[] = [];
  if (bare) parts.push("This topic's sources show the quoted passage only. Titles, authors and links are not recorded.");
  if (pointsMissing) parts.push('The point each source makes is not recorded.');
  return parts.length > 0 ? { text: parts.join(' '), bare } : null;
}
