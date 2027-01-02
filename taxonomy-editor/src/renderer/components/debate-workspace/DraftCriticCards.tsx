// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3996 (Design t/3998, part 4): the critics on one problem, as cards in a row, stacked when narrow. Presentational.

import type { ReactNode } from 'react';
import type { DraftReason, DraftWhy } from '@lib/debate/draftTest/types';
import { STANCE_WORDS, needsOf, type CriticCard } from './draftCardsModel';
import { NO_REASONS } from './draftProblemScreenModel';
import { NodePopupButton } from './NodePopupButton';

interface Common {
  label: (id: string) => string;
  /** Asking for reasons is an AI call: off while one runs, and for a reader who may not run the draft. */
  asking: boolean;
  onAskReasons: () => void;
}

/** What was named beside a reason: an idea with its id as text, a line of the critic's own values, or nothing. The idea
 *  often does not support the reason (t/4012), so it is only "related". */
function Source({ reason, label }: { reason: DraftReason; label: string }) {
  if (reason.idea) return <span className="dr-source">Related idea: <NodePopupButton nodeId={reason.idea} className="dp-link dr-idea-open" detailed /></span>;
  return <span className="dr-source">{reason.line ? `From the ${label}’s own values: “${reason.line.replace(/^\d{1,2}[.)]\s+/, '')}”` : 'No idea or value was named for this reason.'}</span>;
}

/** A reason the critic did not give is left out. */
function Why({ why, label }: { why: DraftWhy; label: string }) {
  const said = ([['Believes', why.belief], ['Wants', why.desire], ['Would do', why.intention]] as const).filter((r): r is [typeof r[0], DraftReason] => !!r[1]?.text);
  if (!why.must_achieve && said.length === 0 && !why.takes_for_granted) return <p className="dr-unheard">It gave no reason.</p>;
  return (
    <>
      {why.must_achieve && (
        <>
          <p className="dr-label">What would satisfy the {label}</p>
          <p className="dr-must">{why.must_achieve}</p>
        </>
      )}
      {(said.length > 0 || why.takes_for_granted) && (
        <>
          <p className="dr-label">Why</p>
          <dl>
            {said.map(([name, reason]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd><span>{reason.text}</span><Source reason={reason} label={label} /></dd>
              </div>
            ))}
            {why.takes_for_granted && <div><dt>Says your words take for granted</dt><dd>{why.takes_for_granted}</dd></div>}
          </dl>
        </>
      )}
    </>
  );
}

/** A critic that raised the problem: its reasons, or why there are none. */
function Raised({ card, label, asking, onAskReasons }: Common & { card: CriticCard & { kind: 'raised' } }): ReactNode {
  const { column } = card;
  const name = label(card.camp);
  if (column.state === 'why') return <Why why={column.why} label={name} />;
  if (column.state === 'dropped') return <p className="dr-unheard">{NO_REASONS.dropped}</p>;
  const again = column.state === 'unread';
  const does = again ? 'Try again' : 'Ask for its reasons';
  return (
    <p className="dr-unheard">
      {NO_REASONS[again ? 'unread' : 'unasked']}{' '}
      <button type="button" className="dp-link" disabled={asking} aria-label={`${does}: ${name}`} onClick={onAskReasons}>{does}</button>
    </p>
  );
}

const MARKS: Partial<Record<CriticCard['kind'], string>> = { raised: 'Raised it', agreed: 'Agreed when asked', not: 'Asked' };

function stanceOf(card: CriticCard): string {
  if (card.kind === 'agreed') return STANCE_WORDS[card.verdict];
  if (card.kind === 'not') return 'Not a problem for it';
  return card.kind === 'raised' && card.column.state !== 'dropped' ? STANCE_WORDS[card.column.verdict] : '';
}

function Body({ card, ...common }: Common & { card: CriticCard }): ReactNode {
  if (card.kind === 'raised') return <Raised card={card} {...common} />;
  if (card.kind === 'agreed') return <Why why={card.why ?? {}} label={common.label(card.camp)} />;
  if (card.kind === 'not') return null;
  return card.lines.map(line => <p key={line} className="dr-unheard">{line}</p>);
}

export function DraftCriticCards({ cards, ...common }: Common & { cards: readonly CriticCard[] }) {
  return (
    <>
      <ul className="dr-critics">
        {cards.map(card => {
          const stance = stanceOf(card);
          return (
            <li key={card.camp} className={`dr-critic dr-critic-${card.kind} dr-of-${card.camp}`} aria-label={common.label(card.camp)}>
              <p className="dr-critic-head">
                <strong className={`dr-camp-${card.camp}`}>{common.label(card.camp)}</strong>
                {MARKS[card.kind] && <span className={`dr-mark dr-mark-${card.kind}`}>{MARKS[card.kind]}</span>}
                {stance && <span className="dr-stance">{stance}</span>}
              </p>
              {card.noted && <p className="dr-unheard">It also noted this in the wording.</p>}
              <Body card={card} {...common} />
            </li>
          );
        })}
      </ul>
      {needsOf(cards).length > 1 && <p className="dr-foot">The critics can want different results from a change.</p>}
    </>
  );
}
