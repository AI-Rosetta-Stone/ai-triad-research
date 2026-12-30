// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useInquiryStore } from '../../hooks/useInquiryStore';
import { normalizeDebateOrigin } from '@lib/debate/types';
import { PERSPECTIVE_ORDER, type PerspectiveCamp } from '@lib/electron-shared/perspectiveProfiles';
import { useTopicSeats } from '../../topic/seats';
import { TheoryLink } from '../shared/TheoryLink';
import { usePolicySourceName } from '../policy/usePolicySourceName';
import { isDebatePopoutWindow } from '../../hooks/useDebateStore/shared/guards';
import { PerspectiveChip } from './PerspectiveCard';
import { generatedHeading, sourceLink, type TopicTitleFields } from './debateHeading';
import { SourceLink } from './SourceLink';
import './DebateHeader.css';

type DWStore = ReturnType<typeof useDebateStore.getState>;
type ActiveDebateSession = NonNullable<DWStore['activeDebate']>;

// Substantive transcript entry types counted as a speaker's "turns" in the DEBATERS
// strip — openings + statements + cross-responses, matching the set the transcript
// renders as that speaker's cards (t/2293 spec §Band 3).
const TURN_ENTRY_TYPES = new Set(['opening', 'statement', 'cross_respond']);

function isPerspectiveCamp(key: string): key is PerspectiveCamp {
  return (PERSPECTIVE_ORDER as readonly string[]).includes(key);
}

function poverTurnCount(activeDebate: ActiveDebateSession, pover: string): number {
  return activeDebate.transcript.filter(e => e.speaker === pover && TURN_ENTRY_TYPES.has(e.type)).length;
}

/** Humanize a URL for display: drop the scheme + leading `www.` and any trailing slash. */
export function humanizeUrl(s: string): string {
  return s.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '');
}

/** Derive the header's display title + source subtitle (t/2293 review). Some debates
 *  have a raw-URL `topic.final` like "Discuss: https://www.…/foo" which would make the
 *  h2 and the source line show the same URL twice. Strip a leading "Discuss:", humanize
 *  a bare-URL topic, and suppress the source line when it would merely repeat the title. */
export function deriveHeaderTitle(topicFinal: string, sourceRef: string | null | undefined): {
  displayTitle: string; sourceDisplay: string | null;
} {
  const stripped = (topicFinal ?? '').replace(/^\s*discuss:\s*/i, '').trim();
  const titleIsUrl = /^https?:\/\//i.test(stripped);
  const displayTitle = (titleIsUrl ? humanizeUrl(stripped) : stripped) || (topicFinal ?? '');
  if (!sourceRef) return { displayTitle, sourceDisplay: null };
  const humanSource = humanizeUrl(sourceRef);
  return { displayTitle, sourceDisplay: humanSource === displayTitle ? null : humanSource };
}

// t/4678/t/4693: `inquiryJobId` is a legacy sibling of `origin`, not nested under it (persisted
// by the web host's old persistInquiryDebateSession as `{ ...session, origin: 'inquiry',
// inquiryJobId: jobId }`) — normalizeDebateOrigin (t/4679) needs both to recover `inquiry_id`
// from an old string-origin session. New sessions already carry the typed object.
function debateOrigin(activeDebate: ActiveDebateSession): ReturnType<typeof normalizeDebateOrigin> {
  return normalizeDebateOrigin(activeDebate.origin, (activeDebate as unknown as { inquiryJobId?: unknown }).inquiryJobId);
}

/**
 * t/4693: back-link to the originating question, split out of t/4683's `DebateTab.tsx` attempt
 * (Design review, t/4683#6) — `DebateWorkspace` is the only place a running/finished debate
 * actually renders, so the link belongs in its header, not `DebateDetailSummary`. The question
 * text IS the debate's topic (runInquiryPipeline passes the question straight into runDebate) —
 * no separate fetch by inquiry_id needed. In a pop-out window, `setActiveTab` runs in the
 * pop-out's own renderer (which only shows the debate), so the control would do nothing there —
 * render plain text instead of a dead button.
 *
 * t/4693 follow-up (Design review of the merged PR, t/4693#2): the question is already the
 * header title, so repeating it in full here added 4 extra lines at 1100px. Now a single short
 * line — "From a question · View the answer" (main window) or "From a question in Ask a
 * Question" (pop-out, plain text, no italic) — with the question named only in the button's
 * aria-label, not its visible text.
 */
function FromQuestionLink({ activeDebate }: { activeDebate: ActiveDebateSession }) {
  const origin = debateOrigin(activeDebate);
  const handleOpenQuestion = useCallback(() => {
    if (!origin?.inquiry_id) return;
    useTaxonomyStore.getState().setActiveTab('inquiry');
    void useInquiryStore.getState().openFromHistory(origin.inquiry_id);
  }, [origin?.inquiry_id]);

  if (origin?.mode !== 'inquiry' || !origin.inquiry_id) return null;

  if (isDebatePopoutWindow()) {
    return <p className="debate-hdr-from-question">From a question in Ask a Question</p>;
  }
  const topic = activeDebate.topic.final || activeDebate.topic.refined || activeDebate.topic.original;
  return (
    <p className="debate-hdr-from-question">
      From a question ·{' '}
      <button
        type="button"
        className="debate-hdr-from-question-link"
        onClick={handleOpenQuestion}
        aria-label={`View the answer to: ${topic}`}
      >
        View the answer
      </button>
    </p>
  );
}

/** t/1316 (Design t/1316#2): the status row is gone; a debate that is NOT closed shows a small chip after the title, because a
 *  running debate changes what the page does. Closed shows nothing, as in the Debate list (t/1309). */
export function notClosedChip(phase: string): string | null {
  if (phase === 'closed') return null;
  return phase === 'cancelled' ? 'Cancelled' : 'In progress';
}

/** The heading and, for an AI-drafted title, its chip (t/1857). With a generated title the heading is the title (2 lines, then ellipsis); otherwise today's text. */
function HeaderTitle({ generated, displayTitle, topicFinal, onShowSetup }: {
  generated: ReturnType<typeof generatedHeading>; displayTitle: string; topicFinal: string; onShowSetup?: () => void;
}) {
  const className = `debate-hdr-title${generated ? ' debate-hdr-title--generated' : ''}`;
  const text = generated ? generated.title : displayTitle;
  const title = generated ? generated.title : topicFinal;
  return (
    <>
      {onShowSetup ? (
        <h2
          className={className}
          title={title}
          role="button"
          tabIndex={0}
          aria-label="Show full topic and setup"
          style={{ cursor: 'pointer' }}
          onClick={onShowSetup}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onShowSetup()}
        >
          {text}
        </h2>
      ) : (
        <h2 className={className} title={title}>{text}</h2>
      )}
      {generated?.aiDrafted && <span className="debate-hdr-ai-chip" title={generated.chipTitle ?? undefined}>AI-drafted</span>}
    </>
  );
}

/** Under the heading: a generated title's description and Source link (t/1857), or today's source line. Plain text only. */
function HeaderSubtitle({ generated, topicFinal, sourceDisplay, sourceRef, slim }: {
  generated: ReturnType<typeof generatedHeading>; topicFinal: string; sourceDisplay: string | null; sourceRef: string | null | undefined; slim: boolean;
}) {
  const source = generated ? sourceLink(topicFinal) : null;
  return (
    <>
      {generated?.description && <p className="debate-hdr-desc">{generated.description}</p>}
      {source && <SourceLink host={source.host} url={source.url} />}
      {/* t/2153: the doc link is on the subtitle line after the source, not on the slim bar */}
      {!slim && <div className="debate-hdr-doclink"><TheoryLink docPath="docs/debate-system-overview.md" text="Debate system overview" compact /></div>}
      {!generated && !slim && sourceDisplay && <span className="debate-hdr-source" title={sourceRef ?? undefined}>{sourceDisplay}</span>}
    </>
  );
}

/** t/2156: what a screen reader hears when a generated title ARRIVES after this header mounted for the same debate (the New Debate dialog closes before the
 *  title is saved, so it cannot announce it). Nothing on first render, for an existing titled debate, when the debate changes, or for a 'fallback' title. */
function useTitleArrivalAnnouncement(debateId: string, generatedTitle: string | null): string {
  const prev = useRef({ id: debateId, title: generatedTitle });
  const [message, setMessage] = useState('');
  useEffect(() => {
    const before = prev.current;
    prev.current = { id: debateId, title: generatedTitle };
    if (before.id !== debateId) setMessage('');
    else if (before.title === null && generatedTitle) setMessage(`Debate titled: ${generatedTitle}`);
  }, [debateId, generatedTitle]);
  return message;
}

/** Redesigned debate window header (t/2293) — title+source with the action controls, and a per-POV DEBATERS strip
 *  (the status+metadata band moved into Details, t/1316). Rendered in the fixed header slot so the
 *  action controls stay always-visible (no scroll regression). The action cluster and
 *  resolved phase label are passed in to keep this component free of the toolbar/
 *  PHASE_TITLES dependency (no import cycle with DebateWorkspace.tsx). */
export const AI_DEBATERS_NOTICE = 'The debaters are AI. This is not advice or reporting.';

export function DebateHeader({
  activeDebate, actions, onShowSetup, slim = false,
}: {
  activeDebate: ActiveDebateSession;
  actions: ReactNode;
  onShowSetup?: () => void;
  /** t/1768: the Report's slim bar: title and actions only, no source line, no debaters strip. */
  slim?: boolean;
}) {
  // POVs actually present, in canonical acc → saf → skp order; falls back to all three
  // if the session doesn't declare active_povers (spec §edge cases).
  const seats = useTopicSeats();
  const presentPovers = seats.map(s => s.key).filter(p => (activeDebate.active_povers ?? seats.map(s => s.key)).includes(p));
  // t/1378 (Design): a camp that is out of the rounds but already spoke stays in the band, marked 'sitting out', so a reader can tell
  // why it stops speaking (the control that took a camp out is gone from the UI; a saved debate can still have one out).
  const bandSeats = seats.filter(s => presentPovers.includes(s.key) || poverTurnCount(activeDebate, s.key) > 0);
  const derived = deriveHeaderTitle(activeDebate.topic.final, activeDebate.source_ref);
  const policyName = usePolicySourceName(activeDebate.source_ref ?? ''); // t/3325: a policy debate's source is the policy's id
  const { displayTitle } = derived;
  const sourceDisplay = activeDebate.source_ref && policyName !== activeDebate.source_ref && policyName !== displayTitle ? policyName : derived.sourceDisplay;
  const runningChip = notClosedChip(activeDebate.phase);
  // t/1857: a generated title replaces the raw address as the heading, with the description and a Source link under it; no title, or 'fallback', is today's heading.
  const generated = generatedHeading(activeDebate.topic as TopicTitleFields);
  const titleAnnouncement = useTitleArrivalAnnouncement(activeDebate.id, generated?.title ?? null);

  return (
    <div className={`debate-hdr${slim ? ' debate-hdr--slim' : ''}`}>
      {/* Band 1 — title + source, action controls right */}
      <div className="debate-hdr-band debate-hdr-band1">
        <div className="debate-hdr-title-block">
          <div className={`debate-hdr-title-row${generated ? ' debate-hdr-title-row--generated' : ''}`}>
            <HeaderTitle generated={generated} displayTitle={displayTitle} topicFinal={activeDebate.topic.final} onShowSetup={onShowSetup} />
            {runningChip && <span className="debate-hdr-state-chip">{runningChip}</span>}
            <span className="debate-hdr-title-status" aria-live="polite" aria-atomic="true">{titleAnnouncement}</span>
          </div>
          {/* t/3774: on every view of a debate and its result, so it is in both the full and the slim header. */}
          <p className="debate-hdr-ai-notice">{AI_DEBATERS_NOTICE}</p>
          <HeaderSubtitle generated={generated} topicFinal={activeDebate.topic.final} sourceDisplay={sourceDisplay} sourceRef={activeDebate.source_ref} slim={slim} />
          {!slim && <FromQuestionLink activeDebate={activeDebate} />}
        </div>
        {actions}
      </div>

      {/* Band 3 — DEBATERS strip, one cell per POV with a per-POV colored accent bar */}
      {!slim && <div className="debate-hdr-band debate-hdr-band3">
        <div className="debate-hdr-debaters-summary">
          <span className="debate-hdr-debaters-label">DEBATERS</span>
          <span className="debate-hdr-debaters-count">{presentPovers.length} position{presentPovers.length === 1 ? '' : 's'}</span>
        </div>
        {bandSeats.map(({ key: pover, label, color }) => {
          const turns = poverTurnCount(activeDebate, pover);
          const sittingOut = !presentPovers.includes(pover);
          return (
            <div className={`debate-hdr-pov-cell${sittingOut ? ' debate-hdr-pov-cell-out' : ''}`} key={pover}>
              <span className="debate-hdr-pov-accent" aria-hidden="true" style={{ background: color }} />
              {/* t/1398 (D-36 A): the name opens the 'About this perspective' card. Only the AI camps have a profile (t/3128). */}
              {isPerspectiveCamp(pover)
                ? <PerspectiveChip camp={pover} className="perspective-chip--plain debate-hdr-pov-name">{label}</PerspectiveChip>
                : <span className="debate-hdr-pov-name">{label}</span>}
              <span className="debate-hdr-pov-turns">{turns} turn{turns === 1 ? '' : 's'}{sittingOut && <span className="debate-hdr-pov-out">, sitting out</span>}</span>
            </div>
          );
        })}
      </div>}
    </div>
  );
}
