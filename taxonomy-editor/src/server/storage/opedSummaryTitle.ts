// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2545 (t/2494; Shared Lib's types t/2543): the four optional title fields an op-ed set's list summary carries. `short_title`, `title_provenance` and `title_model` are copied from the set when each
 * is a non-empty string; `headline` is the FIRST member whose status is 'complete' and whose headline is a non-empty string, so a row can show `short_title ?? headline`, never the raw `topic`
 * (which can be a URL). A field with no value is left OUT, so the summary of a set that has none of them (every set before this work) is byte-for-byte what it was.
 */

import type { OpEdSet, OpEdSetSummary } from '../../../../lib/oped/types.js';

export type OpedSummaryTitleFields = Pick<OpEdSetSummary, 'short_title' | 'title_provenance' | 'title_model' | 'headline'>;

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

export function opedSummaryTitleFields(set: Pick<OpEdSet, 'opeds' | 'short_title' | 'title_provenance' | 'title_model'>): OpedSummaryTitleFields {
  const out: OpedSummaryTitleFields = {};
  if (nonEmpty(set.short_title)) out.short_title = set.short_title;
  if (nonEmpty(set.title_provenance)) out.title_provenance = set.title_provenance;
  if (nonEmpty(set.title_model)) out.title_model = set.title_model;
  const first = (Array.isArray(set.opeds) ? set.opeds : []).find(m => m?.status === 'complete' && nonEmpty(m.headline));
  if (first) out.headline = first.headline;
  return out;
}
