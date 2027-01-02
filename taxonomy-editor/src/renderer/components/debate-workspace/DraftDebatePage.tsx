// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3991 (Design t/3989): "Read the debate", one section at a time. Each step of the test is a card: what the readers
// said round by round, then what the app did with it. Presentational.

import { useRef, useState } from 'react';
import type { DraftTest } from '@lib/debate/draftTest/types';
import type { DraftCallLog } from '@lib/debate/draftTest/callLog';
import type { TranscriptEntry } from '@lib/debate/types';
import { scrollWithin } from '../../utils/scrollWithin';
import { hasDropCap } from './dropCap';
import { DraftStepCard, type DraftStepCardProps } from './DraftStepCard';
import { DraftWords, InDraft } from './DraftWords';
import { RoundHeading } from './RoundHeading';
import { StatementTierPills } from './StatementTierPills';
import { countWord, turnsOf, type DraftSection, type DraftTurn } from './draftDebateModel';
import { askedWhy, checkStatement, debatedSections, firstLookCalls, firstLookLines, listStatement, runOf, splitOpening, stepCalls, turnCalls } from './draftStepsModel';
import './DraftDebate.css';

type OpenProblem = (partId: string, problemId: string) => void;

/** Which view each card shows: the page's choice, and the cards set one by one since. */
interface Views { every: string; own: Record<string, string> }

type CardShared = Pick<DraftStepCardProps, 'log' | 'label' | 'company'> & { tierOf: (id: string) => string; setTier: (id: string, tier: string) => void };

const card = (shared: CardShared, id: string) => ({
  id, log: shared.log, label: shared.label, company: shared.company, tier: shared.tierOf(id), onTier: (tier: string) => shared.setTier(id, tier),
});

/** The sentence an objection is about, and the way to the problem it became. */
function Raised({ turn, partId, text, onOpenProblem }: { turn: DraftTurn; partId: string; text: string; onOpenProblem?: OpenProblem }) {
  return turn.raised.map(({ number, problem }) => (
    <div key={problem.id} className="ds-raised">
      <blockquote><InDraft text={text} quote={problem.quote} shown={`“${problem.quote}”`} /></blockquote>
      <span>Became problem {number}</span>
      {onOpenProblem && <button type="button" className="dp-link" aria-label={`Open problem ${number}`} onClick={() => onOpenProblem(partId, problem.id)}>Open the problem</button>}
    </div>
  ));
}

function TurnCard({ turn, entry, section, shared, onOpenProblem }: {
  turn: DraftTurn; entry: TranscriptEntry; section: DraftSection; shared: CardShared; onOpenProblem?: OpenProblem;
}) {
  const { part } = section;
  const text = part.debated_text ?? part.text;
  const calls = turnCalls(shared.log.draft_calls ?? [], part, turn);
  const tried = calls.length > 0 ? ` in ${calls.length} ${calls.length === 1 ? 'try' : 'tries'}` : '';
  const { says, rest } = splitOpening(turn.text);
  const when = turn.round === 1 ? 'Opening' : `Round ${turn.round}`;
  return (
    <>
      <DraftStepCard
        {...card(shared, turn.id)}
        name={shared.label(turn.camp)} kind={says ? `${when} · ${says}` : when} camp={turn.camp}
        // An answer with no objection and no ideas has nothing to explain.
        why={turn.failed || (turn.silent && entry.taxonomy_refs.length === 0 && !entry.policy_refs?.length) ? undefined : entry} groups={calls.length > 0 ? [{ camp: turn.camp, calls }] : []}
      >
        {turn.failed ? (
          <p className="debate-statement-content prose">
            Gave no usable answer{tried}.{' '}
            <button type="button" className="dp-link" onClick={() => shared.setTier(turn.id, 'reasoning')}>See what it was asked and what it said</button>
          </p>
        ) : (
          <div className={`debate-statement-content prose${hasDropCap(rest) ? ' has-dropcap' : ''}`}>
            <p className="ds-said"><DraftWords said={rest} text={text} /></p>
          </div>
        )}
      </DraftStepCard>
      <Raised turn={turn} partId={part.id} text={text} onOpenProblem={onOpenProblem} />
    </>
  );
}

function FirstLook({ section, shared }: { section: DraftSection; shared: CardShared }) {
  const groups = firstLookCalls(shared.log.draft_calls ?? []);
  const lines = firstLookLines(section.part, shared.label);
  if (lines.length === 0 && groups.length === 0) return null;
  return (
    <DraftStepCard {...card(shared, `first-${section.part.id}`)} name="First look" kind="Before the debate" groups={groups} partly>
      <div className="debate-statement-content prose">
        {lines.length === 0 ? <p>Nothing was saved for this section.</p> : lines.map(line => <p key={line}>{line}</p>)}
        {groups.length > 0 && <p className="ds-aside">Each reader read your whole draft in one call, so How covers every section.</p>}
      </div>
    </DraftStepCard>
  );
}

/** A section nobody objected to says so once; each answer, and what was asked to get it, stays a press away. */
function Quiet({ section, entries, shared }: { section: DraftSection; entries: Map<string, TranscriptEntry>; shared: CardShared }) {
  const [open, setOpen] = useState(false);
  const count = section.turns.filter(t => t.round === 1).length;
  return (
    <>
      <div className="ds-note">
        <p>{count === 1 ? 'The reader read this section and had no objection.' : `All ${countWord(count)} readers read this section and had no objection.`}</p>
        <button type="button" className="dp-link" aria-expanded={open} onClick={() => setOpen(v => !v)}>{open ? 'Hide each reader’s answer' : 'Show each reader’s answer'}</button>
      </div>
      {open && <Rounds section={section} entries={entries} shared={shared} />}
    </>
  );
}

function AfterRounds({ section, shared }: { section: DraftSection; shared: CardShared }) {
  const { part } = section;
  const calls = shared.log.draft_calls ?? [];
  const steps = [
    { step: 'summary' as const, name: 'List of problems', shown: part.problems !== undefined, said: listStatement(part) },
    { step: 'check' as const, name: 'Second check', shown: !!part.checked_by, said: checkStatement(part) },
    { step: 'why' as const, name: 'Why each reader objects', shown: askedWhy(part, calls), said: 'Each reader was asked why it objects. The answers are on each problem.' },
  ].map(s => ({ ...s, groups: stepCalls(calls, s.step, part) })).filter(s => s.shown || s.groups.length > 0);
  if (steps.length === 0) return null;
  return (
    <>
      <h3 className="debate-round-heading">
        <span className="debate-round-kicker">After the last round</span>
        <span className="debate-round-title">What the app did with the answers</span>
      </h3>
      {steps.map(s => (
        <DraftStepCard key={s.step} {...card(shared, `${s.step}-${part.id}`)} name={s.name} groups={s.groups} partly>
          <div className="debate-statement-content prose"><p>{s.said}</p></div>
        </DraftStepCard>
      ))}
    </>
  );
}

/** The section's whole text on request, so the author can read what the readers read (t/3989#3). */
function WholeSection({ section }: { section: DraftSection }) {
  const [open, setOpen] = useState(false);
  const { part } = section;
  const changed = part.debated_text !== undefined && part.debated_text !== part.text;
  return (
    <div className="ds-whole">
      {changed && <p className="ds-note">You have changed this section since the readers read it.</p>}
      <button type="button" className="dp-link" aria-expanded={open} onClick={() => setOpen(v => !v)}>{open ? 'Hide the section' : 'Show the whole section'}</button>
      {open && <blockquote>{part.debated_text ?? part.text}</blockquote>}
    </div>
  );
}

/** A section that was tested again keeps what the readers said before, folded, newest first. */
function Earlier({ section, transcript, entries, shared }: {
  section: DraftSection; transcript: readonly TranscriptEntry[]; entries: Map<string, TranscriptEntry>; shared: CardShared;
}) {
  const [open, setOpen] = useState(false);
  const { part } = section;
  const results = (part.earlier ?? []).flatMap(e => (e.result ? [{ text: e.text, ids: e.result.entry_ids }] : [])).reverse();
  const before = results.map(r => ({
    ...section, part: { ...part, text: r.text, debated_text: r.text, run: runOf(shared.log.draft_calls ?? [], r.ids) }, turns: turnsOf(r.ids, transcript),
  })).filter(s => s.turns.length > 0);
  if (before.length === 0) return null;
  return (
    <div className="ds-earlier">
      <button type="button" className="dp-link" aria-expanded={open} onClick={() => setOpen(v => !v)}>Earlier debate of this section</button>
      {open && before.map(s => (
        <div key={s.turns[0].id}>
          <blockquote className="ds-then">{s.part.text}</blockquote>
          <Rounds section={s} entries={entries} shared={shared} />
        </div>
      ))}
    </div>
  );
}

function Rounds({ section, entries, shared, onOpenProblem }: {
  section: DraftSection; entries: Map<string, TranscriptEntry>; shared: CardShared; onOpenProblem?: OpenProblem;
}) {
  return [...new Set(section.turns.map(t => t.round))].map(round => (
    <div key={round}>
      <RoundHeading entryId={`${section.part.id}-${round}`} text={`Round ${round}: ${round === 1 ? 'What each reader says first' : 'They answer each other'}`} />
      {section.turns.filter(t => t.round === round).map(turn => (
        <TurnCard key={turn.id} turn={turn} entry={entries.get(turn.id)!} section={section} shared={shared} onOpenProblem={onOpenProblem} />
      ))}
    </div>
  ));
}

export interface DraftDebatePageProps {
  draft: DraftTest;
  sections: readonly DraftSection[];
  transcript: readonly TranscriptEntry[];
  /** The debate's saved AI calls; empty on a test run before they were saved. */
  log: DraftCallLog;
  campLabel: (id: string) => string;
  company: (model: string) => string;
  onBack: () => void;
  onOpenProblem?: OpenProblem;
  /** The section to open on, when the author came from one of its problems. */
  startPartId?: string;
}

export function DraftDebatePage({ startPartId, draft, sections, transcript, log, campLabel, company, onBack, onOpenProblem }: DraftDebatePageProps) {
  // The section the author came from, else the first with an objection.
  const [at, setAt] = useState(() => {
    const debated = debatedSections(sections);
    const from = debated.findIndex(s => s.part.id === startPartId);
    return from >= 0 ? from : Math.max(0, debated.findIndex(s => !s.quiet));
  });
  const [views, setViews] = useState<Views>({ every: 'detailed', own: {} });
  const top = useRef<HTMLHeadingElement>(null);
  const shown = debatedSections(sections);
  const index = Math.min(at, shown.length - 1);
  const section = shown[index];
  const entries = new Map(transcript.map(e => [e.id, e]));
  const shared: CardShared = {
    log, label: campLabel, company,
    tierOf: id => views.own[id] ?? views.every,
    setTier: (id, tier) => setViews(v => ({ ...v, own: { ...v.own, [id]: tier } })),
  };
  const go = (next: number) => {
    setAt(next);
    scrollWithin(top.current, { block: 'start' });
    top.current?.focus({ preventScroll: true });
  };
  const pager = shown.length > 1 && (
    <div className="ds-pager">
      {index > 0 && <button type="button" className="dp-link" onClick={() => go(index - 1)}>Previous section</button>}
      {index < shown.length - 1 && <button type="button" className="dp-link" onClick={() => go(index + 1)}>Next section</button>}
    </div>
  );
  return (
    <div className="dd-page">
      <div className="ds-top">
        <button type="button" className="dp-link" onClick={onBack}>‹ All problems</button>
        <div className="ds-every" role="group" aria-label="Every step">
          <span>Every step:</span>
          <StatementTierPills entry={{ id: 'every' }} activeTier={views.every} setEntryDisplayTier={(_, tier) => setViews({ every: tier ?? 'detailed', own: {} })} />
        </div>
      </div>
      {!section ? <p>Nothing has been debated yet.</p> : (
        <div key={section.part.id} className="ds-section">
          <h2 ref={top} tabIndex={-1}>{draft.parts.length > 1 ? `Section ${section.number} of ${draft.parts.length}: ${section.part.title}` : 'The debate on your draft'}</h2>
          {pager}
          <WholeSection section={section} />
          <FirstLook section={section} shared={shared} />
          {section.quiet
            ? <Quiet section={section} entries={entries} shared={shared} />
            : <Rounds section={section} entries={entries} shared={shared} onOpenProblem={onOpenProblem} />}
          <AfterRounds section={section} shared={shared} />
          <Earlier section={section} transcript={transcript} entries={entries} shared={shared} />
          {pager}
        </div>
      )}
    </div>
  );
}
