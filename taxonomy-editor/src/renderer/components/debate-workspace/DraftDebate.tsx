// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3951, s03 and s16): the debate on a draft, by section and round. The running screen shows it growing; the debate page shows
// it whole. Presentational.

import { useId, type ReactNode } from 'react';
import { scrollWithin } from '../../utils/scrollWithin';
import { countWord, type DraftSection, type DraftTurn } from './draftDebateModel';
import { DraftWords, InDraft } from './DraftWords';
import './DraftDebate.css';

type OpenProblem = (partId: string, problemId: string) => void;

function Turn({ turn, label, beside, partId, text, onOpenProblem }: {
  turn: DraftTurn; label: string; beside: boolean; partId: string; text: string; onOpenProblem?: OpenProblem;
}) {
  return (
    <div className={beside ? 'dd-row dd-beside' : 'dd-row'}>
      {turn.raised.length > 0 && (
        <div className="dd-aside">
          {turn.raised.map(({ number, problem }) => (
            <div key={problem.id}>
              <blockquote><InDraft text={text} quote={problem.quote} shown={`“${problem.quote}”`} /></blockquote>
              <span>Became problem {number}</span>
              {onOpenProblem && <button type="button" className="dp-link" aria-label={`Open problem ${number}`} onClick={() => onOpenProblem(partId, problem.id)}>Open the problem</button>}
            </div>
          ))}
        </div>
      )}
      <div className={turn.failed ? 'dd-turn dd-failed' : 'dd-turn'}>
        <strong>{label}</strong>
        <p><DraftWords said={turn.text} text={text} /></p>
      </div>
    </div>
  );
}

/** One section's turns, grouped by round. From the first turn that raised a problem, later ones sit in its column. */
function Rounds({ section, campLabel, onOpenProblem }: { section: DraftSection; campLabel: (id: string) => string; onOpenProblem?: OpenProblem }) {
  const first = section.turns.findIndex(t => t.raised.length > 0);
  const rounds = [...new Set(section.turns.map(t => t.round))];
  return rounds.map(round => (
    <div key={round}>
      <h4 className="dd-round">Round {round} · {round === 1 ? 'each reader reads on its own' : 'they answer each other'}</h4>
      {section.turns.map((turn, i) => turn.round === round && (
        <Turn key={turn.id} turn={turn} label={campLabel(turn.camp)} beside={first >= 0 && i >= first} partId={section.part.id} text={section.part.debated_text ?? section.part.text} onOpenProblem={onOpenProblem} />
      ))}
    </div>
  ));
}

export interface DraftDebateProps {
  sections: readonly DraftSection[];
  campLabel: (id: string) => string;
  /** One section is never called "Section 1". */
  numbered: boolean;
  onOpenProblem?: OpenProblem;
  /** The id of each section's heading, for the jump links. */
  headingId: (partId: string) => string;
}

export function DraftDebate({ sections, campLabel, numbered, onOpenProblem, headingId }: DraftDebateProps) {
  return (
    <div className="dd-debate">
      {sections.filter(s => s.turns.length > 0 || s.instead).map(section => (
        <section key={section.part.id}>
          {numbered && <h3 id={headingId(section.part.id)} tabIndex={-1} className="dd-section">Section {section.number}, {section.part.title}</h3>}
          {section.instead && <p className="dd-turn dd-quiet">{section.instead}</p>}
          {section.quiet
            ? <p className="dd-turn dd-quiet">No reader objected, so there was no debate.</p>
            : <Rounds section={section} campLabel={campLabel} onOpenProblem={onOpenProblem} />}
        </section>
      ))}
    </div>
  );
}

/** s16: the whole debate, with a way back and jumps to each section. */
export function DraftDebatePage({ sections, campLabel, readers, numbered, onBack, onOpenProblem }: Omit<DraftDebateProps, 'headingId'> & {
  readers: number; onBack: () => void; onOpenProblem?: OpenProblem;
}) {
  const base = useId();
  const headingId = (partId: string) => `${base}-${partId}`;
  const jump = (partId: string) => {
    const heading = document.getElementById(headingId(partId));
    scrollWithin(heading, { block: 'start' });
    heading?.focus({ preventScroll: true });
  };
  const shown = sections.filter(s => s.turns.length > 0);
  let links: ReactNode = null;
  if (numbered) links = shown.map(s => <button key={s.part.id} type="button" className="dp-link" onClick={() => jump(s.part.id)}>Section {s.number}</button>);
  return (
    <div className="dd-page">
      <h2>What the {countWord(readers)} readers said about your draft</h2>
      <p className="dd-lead">By section and round. Each objection sits beside the sentence it is about. No suggested change is in your draft unless you choose it.</p>
      <div className="dd-actions">
        <button type="button" className="btn btn-primary" onClick={onBack}>Back to the problems</button>
        {links}
      </div>
      {shown.length === 0 && <p>Nothing has been debated yet.</p>}
      <DraftDebate sections={sections} campLabel={campLabel} numbered={numbered} onOpenProblem={onOpenProblem} headingId={headingId} />
    </div>
  );
}
