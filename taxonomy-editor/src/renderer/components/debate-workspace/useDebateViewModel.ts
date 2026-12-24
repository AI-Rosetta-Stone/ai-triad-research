// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768: everything the workspace derives from the debate's view (Report / Brief / Transcript): the view and how to switch it, the statement length the view
// sets, the Report's sections for the outline, why the Report is unavailable, and the announcement of a user-initiated switch.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { useDebateStore } from '../../hooks/useDebateStore';
import type { SynthesisTopData } from './SynthesisTop';
import { effectiveTier, VIEW_LABEL, type DebateView } from './debateViews';
import { runViewTransition } from './viewTransition';
import { reportSections } from './reportSections';
import { useDebateView } from './useDebateView';
import { registerViewSwitcher } from './viewSwitcher';
import { useWhyGrounding } from './whyGrounding';
import type { ReportState } from './TranscriptOutline';
import { warnFallback } from './fallbackWarn';

type DWStore = ReturnType<typeof useDebateStore.getState>;

/** Transcript entry types with no reading-view card (t/4749: adds 'system' to the pre-existing 'clarification' carve-out). */
export function isHiddenTranscriptType(type: string): boolean {
  return type === 'clarification' || type === 'system';
}

function scrollPageToTop(): void {
  const scroller = document.querySelector<HTMLElement>('.debate-scroll-content');
  if (!scroller) { warnFallback('useDebateViewModel', 'ScrollerMissing', 'scrollPageToTop: no .debate-scroll-content to scroll'); return; }
  if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: 0 });
  else scroller.scrollTop = 0;
}

/** What the Terms rows say about the Terms view (t/1809): reported from inside the glossary scope, so null until the scope has measured. */
export interface TermsAvailability { available: boolean; count: number }

export function useDebateViewModel(activeDebate: DWStore['activeDebate'], synthTop: SynthesisTopData | null, storedTier: string, terms: TermsAvailability | null = null) {
  // The Why state is read once for the outline and the Report.
  const why = useWhyGrounding(synthTop ? activeDebate?.transcript : undefined);
  // t/1809: the Terms view exists while the debate has terms. Until the glossary scope has reported (terms is null) a ?view=terms deep link is kept, not dropped.
  const termsCount = terms?.count ?? 0;
  const { view, setView, how, setHow, normaliseHow, openEntry, setEntryTab, normaliseEntry } = useDebateView(activeDebate?.id ?? '', !!synthTop, terms ? terms.available : true);
  // A link that names a statement (Show in transcript, an S link, Go to fact checks) switches to the Transcript when the Report is showing (§3).
  // t/2609: the link's switch flips like a tab switch (runViewTransition); the landing waits for the flip to finish (viewSwitcher).
  useEffect(() => registerViewSwitcher(next => runViewTransition(view, next, () => setView(next))), [view, setView]);
  // t/1795: the announcement belongs to the view it was made for; Back or Forward to another view leaves it stale, so it is dropped (a live region cleared announces nothing).
  const [announced, setAnnounced] = useState<{ view: DebateView; text: string }>({ view, text: '' });
  const announcement = announced.view === view ? announced.text : '';
  const sections = useMemo(() => (synthTop ? reportSections(synthTop.view, why) : null), [synthTop, why]);
  const statementCount = activeDebate ? activeDebate.transcript.filter(e => !isHiddenTranscriptType(e.type) && e.id !== synthTop?.entry.id).length : 0;
  // Why the Report is not available: the debate is still running, or it closed without a synthesis (§5).
  const reportState: ReportState = synthTop ? { available: true } : { available: false, hint: activeDebate?.phase === 'closed' ? 'The report could not be written. Open More to retry.' : 'Not ready yet' };
  /** A user-initiated switch: push the view, start at its top, announce it once. */
  const applyViewSwitch = useCallback((next: DebateView) => {
    setView(next);
    setAnnounced({ view: next, text: next === 'report' ? `Report view, ${sections?.length ?? 0} sections` : next === 'terms' ? `Terms view, ${termsCount} terms` : next === 'how' ? 'How (details) view' : `${VIEW_LABEL[next]} view, ${statementCount} statements` });
    scrollPageToTop();
  }, [setView, sections, statementCount, termsCount]);
  // t/2522: the switch, its announcement and the scroll to the top happen together, inside a view transition where one can run.
  const selectView = useCallback((next: DebateView) => runViewTransition(view, next, () => applyViewSwitch(next)), [view, applyViewSwitch]);
  return { view, why, tier: effectiveTier(storedTier, view) as DWStore['defaultDisplayTier'], sections, reportState, announcement, selectView, how, setHow, normaliseHow, openEntry, setEntryTab, normaliseEntry };
}
