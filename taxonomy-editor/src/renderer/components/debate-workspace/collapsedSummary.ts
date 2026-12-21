// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2157 (Design t/2157#4): a COLLAPSED turn card stays collapsed and shows identity plus claim in every View mode, so the toolbar's
// Statement | Why | How would change nothing on it. Why and How therefore add ONE muted summary line under the claim. Pure: the card
// supplies the data, this builds the parts. The count is first and `+K more` last, so the text that truncates is the node label or the focus point.

import type { TaxonomyRef } from '@lib/debate/types';
import type { StatementHowModel } from './statementHow';
import { lengthTier, modeOfTier, shownTier, type DisplayMode } from './utils';
import { campFile, type CampFileState } from '../../hooks/useTaxonomyStore/campFiles';

export interface WhyLineParts {
  kind: 'why';
  /** `Why: 3 nodes,` or `Why: no taxonomy nodes cited`, or `Why: loading`. Never truncated. */
  lead: string;
  /** The first node as `id label` (the label alone is what truncates); empty when there is none. */
  node: string;
  /** `, +2 more`, only when more nodes follow the first. */
  more: string;
}

export interface HowLineParts {
  kind: 'how';
  /** `How: 3 claims, 1 attack, 2 assumptions.` or `How: no plan recorded` or `How: loading`. Never truncated. */
  lead: string;
  /** The focus point, the part that truncates; empty when the statement has none. */
  focus: string;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The Why line. `refs` come in the order the card's own Why tab lists them (orderedNodeRefs); `labelOf` resolves a node's label. */
export function whyLine(refs: readonly TaxonomyRef[], labelOf: (ref: TaxonomyRef) => string): WhyLineParts {
  if (refs.length === 0) return { kind: 'why', lead: 'Why: no taxonomy nodes cited', node: '', more: '' };
  const first = refs[0];
  const label = labelOf(first).trim();
  return {
    kind: 'why',
    lead: `Why: ${plural(refs.length, 'node')},`,
    node: label && label !== first.node_id ? `${first.node_id} ${label}` : first.node_id,
    more: refs.length > 1 ? `, +${refs.length - 1} more` : '',
  };
}

/** The How line from the statement's own plan data (buildStatementHow). `model` is null while the argument network is not there yet. */
export function howLine(model: StatementHowModel | null, loading: boolean): HowLineParts {
  if (!model) return { kind: 'how', lead: loading ? 'How: loading' : 'How: no plan recorded', focus: '' };
  const counts = [
    model.claims.length > 0 && plural(model.claims.length, 'claim'),
    model.attackCount > 0 && plural(model.attackCount, 'attack'),
    model.assumptions.length > 0 && plural(model.assumptions.length, 'assumption'),
  ].filter(Boolean) as string[];
  const focus = (model.focus ?? '').trim();
  if (counts.length === 0 && !focus) return { kind: 'how', lead: 'How: no plan recorded', focus: '' };
  return { kind: 'how', lead: counts.length > 0 ? `How: ${counts.join(', ')}.` : 'How:', focus };
}

/** Whether the taxonomy the Why line's labels come from has loaded: one file per camp of the TOPIC (not a fixed list of camps), plus the situations. TL review p/11#527. */
export function taxonomyLoadedFor(state: CampFileState & { situations?: unknown }, campKeys: readonly string[]): boolean {
  const campState = { ...state, campKeys };
  return campKeys.every(key => campFile(campState, key) != null) && state.situations != null;
}

const MODE_NAME: Record<DisplayMode, string> = { text: 'Statement', why: 'Why', analysis: 'How' };

/** Design (p/14#606): the note on the dot a collapsed card carries when its own tier puts it in a different View mode than the page: `Shows Why; the page is set to How`.
 *  Null when the card has no override of its own, or its override is the same mode as the page (nothing differs for the reader to see). */
export function overrideNoteOf(entryTier: string | undefined, pageTier: string): string | null {
  if (!entryTier) return null;
  const own = modeOfTier(lengthTier(shownTier(entryTier)));
  const page = modeOfTier(lengthTier(shownTier(pageTier)));
  return own === page ? null : `Shows ${MODE_NAME[own]}; the page is set to ${MODE_NAME[page]}`;
}
