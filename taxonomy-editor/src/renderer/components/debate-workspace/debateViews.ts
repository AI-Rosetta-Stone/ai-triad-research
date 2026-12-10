// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md, t/1765): a debate page shows one view at a time: Report (the synthesis), Brief (header block and every statement in
// its brief form) or Transcript (the same page, every statement in its Full form). The view is in the URL (?view=) and in component state; this file is the
// pure part: parsing, the default rule and the path.

import { lengthTier, modeOfTier, shownTier } from './utils';

// t/1809: Terms is its own view (the debate's glossary, organizations and people), after Transcript; it holds no statements.
export type DebateView = 'report' | 'brief' | 'transcript' | 'terms';
export const DEBATE_VIEWS: readonly DebateView[] = ['report', 'brief', 'transcript', 'terms'];
export const VIEW_LABEL: Record<DebateView, string> = { report: 'Report', brief: 'Brief', transcript: 'Transcript', terms: 'Terms' };

/** The statement form a view shows: Brief is brief, Transcript is full. Report shows no statements. */
export function tierOfView(view: DebateView): 'brief' | 'detailed' {
  return view === 'transcript' ? 'detailed' : 'brief';
}

const isView = (v: string | null | undefined): v is DebateView => v === 'report' || v === 'brief' || v === 'transcript' || v === 'terms';

/** The `view` query value of a history path: a valid view, or null when it is absent or unknown. */
export function parseView(path: string | null | undefined): DebateView | null {
  const q = (path ?? '').split('?')[1];
  if (!q) return null;
  const v = new URLSearchParams(q).get('view');
  return isView(v) ? v : null;
}

/** The view shown: the requested one, else Report when a synthesis exists, else Brief. A Report asked for with no synthesis is Brief (spec §3). */
export function resolveView(requested: DebateView | null, hasReport: boolean, hasTerms = false): DebateView {
  if (requested === 'terms' && !hasTerms) return hasReport ? 'report' : 'brief';
  if (requested === 'report' && !hasReport) return 'brief';
  return requested ?? (hasReport ? 'report' : 'brief');
}

/** `path` with its `view` query value set, keeping every other parameter (`community=1`, `from=home`). */
export function withView(path: string, view: DebateView): string {
  const [pathname, query = ''] = path.split('?');
  const params = new URLSearchParams(query);
  params.set('view', view);
  return `${pathname}?${params.toString()}`;
}

/**
 * The tier statements show by default: the view's text length when the debate-wide mode is Statement, else the stored Why / How tier.
 * The stored default is no longer written for the length (t/1768): the view sets it.
 */
export function effectiveTier(stored: string, view: DebateView): string {
  const mode = modeOfTier(lengthTier(shownTier(stored)));
  return mode === 'text' ? tierOfView(view) : stored;
}

/** The tier a statement card starts on: the view's length in Statement mode, else the stored Why / How tier; the stored one when there is no view (a card outside the workspace). */
export function cardDefaultTier(stored: string, viewTier: 'brief' | 'detailed' | null): string {
  return viewTier && modeOfTier(lengthTier(shownTier(stored))) === 'text' ? viewTier : stored;
}
