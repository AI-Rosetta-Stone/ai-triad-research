// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3996 (Design t/3998, part 4), t/4044 (D-387): the critics on one problem. One lined-up table where there is room for it, so the
// same question sits on the same line for all three; stacked cards where there is not. Presentational.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { DraftReason, DraftWhy } from '@lib/debate/draftTest/types';
import { STANCE_WORDS, needsOf, type CriticCard } from './draftCardsModel';
import { NO_REASONS } from './draftProblemScreenModel';
import { NodePopupButton } from './NodePopupButton';
import './DraftCriticGrid.css';

interface Common {
  label: (id: string) => string;
  /** Asking for reasons is an AI call: off while one runs, and for a reader who may not run the draft. */
  asking: boolean;
  onAskReasons: () => void;
}

/** What was named beside a reason: an idea with its id as text, a line of the critic's own values, or nothing. The idea
 *  often does not support the reason (t/4012), so it is only "related". A values line is long, so it is folded. */
function Source({ reason, label, of }: { reason: DraftReason; label: string; of: string }) {
  const [open, setOpen] = useState(false);
  if (reason.idea) return <span className="dr-source">Related idea: <NodePopupButton nodeId={reason.idea} className="dp-link dr-idea-open" detailed /></span>;
  if (!reason.line) return <span className="dr-source">No idea or value was named for this reason.</span>;
  const does = open ? 'Hide its values' : 'From its values';
  return (
    <>
      <button type="button" className="dp-link dr-values" aria-expanded={open} aria-label={`${does}: ${label}, ${of}`} onClick={() => setOpen(v => !v)}>{does}</button>
      {open && <span className="dr-source">From the {label}’s own values: “{reason.line.replace(/^\d{1,2}[.)]\s+/, '')}”</span>}
    </>
  );
}

const REASONS = [['Believes', 'belief'], ['Wants', 'desire'], ['Would do instead', 'intention']] as const;

const hasReasons = (why: DraftWhy): boolean => !!why.must_achieve || !!why.takes_for_granted || REASONS.some(([, key]) => why[key]?.text);

const NO_REASON = <p className="dr-unheard">It gave no reason.</p>;

/** A reason the critic did not give is left out. */
function Why({ why, label }: { why: DraftWhy; label: string }) {
  if (!hasReasons(why)) return NO_REASON;
  const said = REASONS.flatMap(([name, key]) => (why[key]?.text ? [{ name, reason: why[key] }] : []));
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
            {said.map(({ name, reason }) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd><span>{reason.text}</span><Source reason={reason} label={label} of={name} /></dd>
              </div>
            ))}
            {why.takes_for_granted && <div><dt>Your draft assumes</dt><dd>{why.takes_for_granted}</dd></div>}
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

/** Name, how it came to the problem, and where it stands. A "not a problem" column says so in its one cell instead. */
function Head({ card, label, stance }: { card: CriticCard; label: (id: string) => string; stance: string }) {
  return (
    <>
      <p className="dr-critic-head">
        <strong className={`dr-camp-${card.camp}`}>{label(card.camp)}</strong>
        {MARKS[card.kind] && <span className={`dr-mark dr-mark-${card.kind}`}>{MARKS[card.kind]}</span>}
        {stance && <span className="dr-stance">{stance}</span>}
      </p>
      {card.noted && <p className="dr-unheard">It also noted this in the wording.</p>}
    </>
  );
}

const classOf = (card: CriticCard): string => `dr-critic-${card.kind} dr-of-${card.camp}`;

/** The reasons a column lines up, or none when it has only a sentence to say. */
function linedUp(card: CriticCard): DraftWhy | undefined {
  const why = card.kind === 'agreed' ? card.why : card.kind === 'raised' && card.column.state === 'why' ? card.column.why : undefined;
  return why && hasReasons(why) ? why : undefined;
}

/** The table's rows. One with nothing from any critic is left out. */
const ROWS: readonly { title: string; has: (why: DraftWhy) => boolean; cell: (why: DraftWhy, label: string) => ReactNode }[] = [
  { title: 'What would satisfy it', has: why => !!why.must_achieve, cell: why => <p className="dr-must">{why.must_achieve}</p> },
  ...REASONS.map(([title, key]) => ({
    title,
    has: (why: DraftWhy) => !!why[key]?.text,
    cell: (why: DraftWhy, label: string) => { const reason = why[key]!; return <><span>{reason.text}</span><Source reason={reason} label={label} of={title} /></>; },
  })),
  { title: 'Your draft assumes', has: why => !!why.takes_for_granted, cell: why => <span>{why.takes_for_granted}</span> },
];

/** The one cell of a column with nothing to line up: today's sentence and button. */
function Unlined({ card, ...common }: Common & { card: CriticCard }): ReactNode {
  if (card.kind === 'not') return <p className="dr-unheard">{stanceOf(card)}</p>;
  if (card.kind === 'agreed') return NO_REASON;
  return <Body card={card} {...common} />;
}

function Grid({ cards, ...common }: Common & { cards: readonly CriticCard[] }) {
  const columns = cards.map(card => ({ card, why: linedUp(card) }));
  const shown = ROWS.filter(row => columns.some(c => c.why && row.has(c.why)));
  // With nothing to line up anywhere, one unnamed row holds the sentences.
  const rows = shown.length > 0 ? shown : [undefined];
  return (
    <table className="dr-grid" aria-label="The critics’ reasons">
      <thead>
        <tr>
          <td />
          {columns.map(({ card }) => (
            <th key={card.camp} scope="col" className={classOf(card)} aria-label={common.label(card.camp)}>
              <Head card={card} label={common.label} stance={card.kind === 'not' ? '' : stanceOf(card)} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, at) => (
          <tr key={row?.title ?? 'none'}>
            {row ? <th scope="row">{row.title}</th> : <td />}
            {columns.map(({ card, why }) => {
              if (!why) return at === 0 && <td key={card.camp} rowSpan={rows.length} className={classOf(card)}><Unlined card={card} {...common} /></td>;
              return <td key={card.camp} className={classOf(card)}>{row!.has(why) ? row!.cell(why, common.label(card.camp)) : <em className="dr-not-given">Not given</em>}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const TABLE_FROM = 900;
const TABLE_MOST = 1100;

/** t/4044: the table may be wider than the text column, which is itself capped (880px), so the room is that of the area that
 *  scrolls. It is measured, and the block stays the column's width while the table reaches out evenly on both sides. */
function useTableRoom() {
  const block = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ width: number; out: number } | null>(null);
  useLayoutEffect(() => {
    const el = block.current;
    const holder = el?.closest('.debate-scroll-content') ?? el?.closest('.dr-page')?.parentElement;
    if (!el || !holder) return;
    const measure = () => {
      const style = getComputedStyle(holder);
      const space = holder.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      const width = Math.min(space, TABLE_MOST);
      setRoom(width >= TABLE_FROM ? { width, out: (el.clientWidth - width) / 2 } : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(holder);
    return () => watch.disconnect();
  }, []);
  return { block, room };
}

export function DraftCriticCards({ cards, ...common }: Common & { cards: readonly CriticCard[] }) {
  const { block, room } = useTableRoom();
  return (
    <>
      <div ref={block}>
        {room ? (
          // eslint-disable-next-line local/no-inline-style -- a measured width and offset, not a theme value
          <div style={{ width: room.width, marginLeft: room.out }}><Grid cards={cards} {...common} /></div>
        ) : (
          <ul className="dr-critics">
            {cards.map(card => (
              <li key={card.camp} className={`dr-critic ${classOf(card)}`} aria-label={common.label(card.camp)}>
                <Head card={card} label={common.label} stance={stanceOf(card)} />
                <Body card={card} {...common} />
              </li>
            ))}
          </ul>
        )}
      </div>
      {needsOf(cards).length > 1 && <p className="dr-foot">The critics can want different results from a change.</p>}
    </>
  );
}
