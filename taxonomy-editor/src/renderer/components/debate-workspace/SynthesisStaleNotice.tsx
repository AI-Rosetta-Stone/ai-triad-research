// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1635 (t/1633; Design ruling t/1636#1): the synthesis was written before some fact checks. One notice row at the top of the
// synthesis panel says so, with a Regenerate synthesis button (one model call, stated before the click). Nothing here on a
// published community copy. The count is factChecksSinceSynthesis (t/1634, Rosetta Stone).
import { useState } from 'react';
import { useDebateStore } from '../../hooks/useDebateStore';
import { factChecksSinceSynthesis } from '../../hooks/useDebateStore/shared/synthesisFreshness';
import { isPublishedCommunityCopy } from '../../hooks/useDebateStore/shared/compressionTrigger';
import { useAnonReadOnly, ANON_READ_ONLY_LINE } from './anonReadOnly';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TranscriptEntry } from '@lib/debate/types';
import './SynthesisStaleNotice.css';
import { scrollWithin } from '../../utils/scrollWithin';
import { whenEntryMounted } from './viewSwitcher';

/** The first heading of the Report (t/1768): focus goes there after a regenerate. */
export const SYNTHESIS_HEADING_SELECTOR = '[data-syn-heading="conclusions"]';

export function staleNoticeText(n: number): string {
  return `Out of date: ${n} fact check${n === 1 ? '' : 's'} since it was written.`;
}

/** The id of the first fact check after the latest synthesis, or null. */
export function firstFactCheckAfterSynthesis(transcript: readonly TranscriptEntry[]): string | null {
  let last = -1;
  for (let i = transcript.length - 1; i >= 0; i--) if (transcript[i].type === 'concluding') { last = i; break; }
  if (last === -1) return null;
  for (let i = last + 1; i < transcript.length; i++) if (transcript[i].type === 'fact-check') return transcript[i].id;
  return null;
}

/** A short reason for the failure line (Design t/1636: 'Couldn't regenerate: <short reason>'). An ActionableError arrives as one long string with Goal / Inner error /
 *  Location / Resolve parts: keep the innermost 'Error: ...' sentence before the first Location or Resolve, and cap it. */
export const SHORT_REASON_FALLBACK = 'the synthesis did not finish';
export function shortReason(raw: string): string {
  const head = raw.split(/\s(?:Location|Resolve):/)[0].split(/\sInner error:/)[0];
  const parts = head.split(/(?:^|\s)Error:\s/);
  const last = (parts[parts.length - 1] || head).replace(/^Synthesis failed:\s*/, '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
  const text = last || SHORT_REASON_FALLBACK;
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function goToFactChecks(id: string | null): void {
  if (!id) return;
  // t/1768: the fact checks are in Brief and Transcript; from the Report this switches to the Transcript first.
  whenEntryMounted(id, el => {
    scrollWithin(el, { block: 'start', behavior: 'auto' });
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
  });
}

function focusHeading(): void {
  document.querySelector<HTMLElement>(SYNTHESIS_HEADING_SELECTOR)?.focus();
}

interface Debate { transcript: readonly TranscriptEntry[]; id?: string }

const countFor = (d: Debate | null | undefined): number => factChecksSinceSynthesis(d as Parameters<typeof factChecksSinceSynthesis>[0]);

/** t/1675: the failure line outlives a remount. The panel remounts when the window crosses the narrow breakpoint (1280 <-> 390), which dropped the line
 *  the reader had not yet acted on. Kept per debate for the session; cleared when a regenerate starts or succeeds, or when the notice no longer applies. */
const failures = new Map<string, string>();
/** For tests: forget every kept failure. */
export function resetStaleFailures(): void { failures.clear(); }

export function SynthesisStaleNotice({ debate }: { debate: Debate }) {
  const requestSynthesis = useDebateStore(s => s.requestSynthesis);
  const generating = useDebateStore(s => !!s.debateGenerating);
  const anonReadOnly = useAnonReadOnly(debate as never);
  const [busy, setBusy] = useState(false);
  const [failure, setFailureState] = useState<string | null>(() => (debate.id ? failures.get(debate.id) ?? null : null));
  // The same mounted notice handed another debate shows that debate's line, not the previous one (state is read at mount, so re-read on an id change).
  const [shownFor, setShownFor] = useState(debate.id);
  if (shownFor !== debate.id) { setShownFor(debate.id); setFailureState(debate.id ? failures.get(debate.id) ?? null : null); }
  const setFailure = (f: string | null): void => {
    setFailureState(f);
    if (debate.id) { if (f) failures.set(debate.id, f); else failures.delete(debate.id); }
  };
  const [announce, setAnnounce] = useState('');
  const n = countFor(debate);
  const live = <span className="syn-stale-live" role="status" aria-live="polite">{announce}</span>;
  if (n < 1 || isPublishedCommunityCopy(debate)) {
    if (debate.id) failures.delete(debate.id); // nothing is out of date any more: an old failure would be stale
    return announce ? live : null;
  }

  const reason = anonReadOnly ? ANON_READ_ONLY_LINE : null;
  const regenerate = async (): Promise<void> => {
    setBusy(true); setFailure(null);
    try {
      await requestSynthesis();
      const st = useDebateStore.getState();
      if (countFor(st.activeDebate) === 0) { setAnnounce('Synthesis regenerated'); focusHeading(); }
      else setFailure(shortReason(st.debateError || ''));
    } catch (e) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'SynthesisStaleNotice', level: 'error', message: 'regenerate synthesis failed', error: { name: e instanceof Error ? e.name : 'Error', message: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack : undefined } });
      setFailure(shortReason(e instanceof Error ? e.message : String(e)));
    } finally { setBusy(false); }
  };
  return (
    <>{live}<div className="syn-stale" role="status" data-testid="synthesis-stale">
      <div className="syn-stale-text">
        <p className="syn-stale-line">
          {staleNoticeText(n)}{' '}
          <button type="button" className="syn-stale-link" onClick={() => goToFactChecks(firstFactCheckAfterSynthesis(debate.transcript))}>Go to fact checks</button>
        </p>
        <p className="syn-stale-note">Regenerating makes one new model call.</p>
        {reason && <p className="syn-stale-note" id="syn-stale-reason">{reason}</p>}
        {failure && <p className="syn-stale-fail">Couldn't regenerate: {failure}. Try again.</p>}
      </div>
      <button type="button" className="syn-stale-btn" onClick={() => void regenerate()}
        disabled={busy || generating || !!reason} aria-describedby={reason ? 'syn-stale-reason' : undefined}>
        {busy ? 'Regenerating…' : 'Regenerate synthesis'}
      </button>
    </div></>
  );
}
