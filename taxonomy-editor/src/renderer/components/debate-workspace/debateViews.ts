// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md, t/1765): a debate page shows one view at a time: Report (the synthesis), Brief (header block and every statement in
// its brief form) or Transcript (the same page, every statement in its Full form). The view is in the URL (?view=) and in component state; this file is the
// pure part: parsing, the default rule and the path.

import { lengthTier, modeOfTier, shownTier } from './utils';

// t/1809: Terms is its own view (the debate's glossary, organizations and people), after Transcript; it holds no statements.
// t/1812: How (details) is the last view: the theory page and the Diagnostics sections, one item at a time (?how=). It holds no statements.
// t/3167: Evidence is its own view (the evidence collected for the debate's statements), after Terms; it holds no statements.
export type DebateView = 'report' | 'brief' | 'transcript' | 'terms' | 'evidence' | 'how';
export const DEBATE_VIEWS: readonly DebateView[] = ['report', 'brief', 'transcript', 'terms', 'evidence', 'how'];
export const VIEW_LABEL: Record<DebateView, string> = { report: 'Report', brief: 'Brief', transcript: 'Transcript', terms: 'Terms', evidence: 'Evidence', how: 'How (details)' };

/** The statement form a view shows: Brief is brief, Transcript is full. Report shows no statements. */
export function tierOfView(view: DebateView): 'brief' | 'detailed' {
  return view === 'transcript' ? 'detailed' : 'brief';
}

const isView = (v: string | null | undefined): v is DebateView => v === 'report' || v === 'brief' || v === 'transcript' || v === 'terms' || v === 'evidence' || v === 'how';

/** The `view` query value of a history path: a valid view, or null when it is absent or unknown. */
export function parseView(path: string | null | undefined): DebateView | null {
  const q = (path ?? '').split('?')[1];
  if (!q) return null;
  const v = new URLSearchParams(q).get('view');
  return isView(v) ? v : null;
}

/** The view shown: the requested one, else Report when a synthesis exists, else Brief. A Report asked for with no synthesis is Brief (spec §3). */
export function resolveView(requested: DebateView | null, hasReport: boolean, hasTerms = false, hasEvidence = true): DebateView {
  if ((requested === 'terms' && !hasTerms) || (requested === 'evidence' && !hasEvidence)) return hasReport ? 'report' : 'brief';
  if (requested === 'report' && !hasReport) return 'brief';
  return requested ?? (hasReport ? 'report' : 'brief');
}

/** t/1812: the `how` query value of a history path (the How (details) item: 'theory' or a Diagnostics section id), or null when absent. */
export function parseHow(path: string | null | undefined): string | null {
  const q = (path ?? '').split('?')[1];
  return q ? new URLSearchParams(q).get('how') || null : null;
}

/** `path` with the How (details) view and item set (`at` is a heading of the theory page to scroll to); other parameters stay. */
export function withHow(path: string, item: string, at?: string): string {
  const [pathname, query = ''] = path.split('?');
  const params = new URLSearchParams(query);
  params.set('view', 'how');
  params.set('how', item);
  if (at) params.set('at', at); else params.delete('at');
  params.delete('entry');
  params.delete('tab');
  return `${pathname}?${params.toString()}`;
}

/** t/1850: the `entry` query value (the transcript entry shown in How (details) > Transcript), or null. */
export function parseEntry(path: string | null | undefined): string | null {
  const q = (path ?? '').split('?')[1];
  return q ? new URLSearchParams(q).get('entry') || null : null;
}

/** t/1850: the `tab` query value (the entry detail's tab), or null. */
export function parseTab(path: string | null | undefined): string | null {
  const q = (path ?? '').split('?')[1];
  return q ? new URLSearchParams(q).get('tab') || null : null;
}

/** t/1850: `path` showing How (details) > Transcript with `entry` open (null: the list), keeping other parameters. `tab` is the entry detail's tab. */
export function withEntry(path: string, entry: string | null, tab?: string | null): string {
  const [pathname, query = ''] = path.split('?');
  const params = new URLSearchParams(query);
  params.set('view', 'how');
  params.set('how', 'transcript');
  params.delete('at');
  if (entry) params.set('entry', entry); else params.delete('entry');
  if (entry && tab) params.set('tab', tab); else params.delete('tab');
  return `${pathname}?${params.toString()}`;
}

/** The `at` query value (the theory page heading to scroll to), or null. */
export function parseAt(path: string | null | undefined): string | null {
  const q = (path ?? '').split('?')[1];
  return q ? new URLSearchParams(q).get('at') || null : null;
}

/** `path` with its `view` query value set, keeping every other parameter (`community=1`, `from=home`). */
export function withView(path: string, view: DebateView): string {
  const [pathname, query = ''] = path.split('?');
  const params = new URLSearchParams(query);
  params.set('view', view);
  if (view !== 'how') { params.delete('how'); params.delete('at'); params.delete('entry'); params.delete('tab'); }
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
