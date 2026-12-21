// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1602 (parent t/1599; Design docs/ux/debate-terms-section.md): the reader's Terms section at the end of the debate page. Everything the
// glossary lists for the debate (both layers), grouped, each name a DebateTerm trigger that opens its card, each turn a link to the
// statement. Read-only; administration stays in 'Manage terms'. Mentions are counted in the transcript.

import { Fragment, useId, useMemo, useState } from 'react';
import { turnsToShow } from '../../shared/DebateTerm';
import { useGlossaryActions } from './GlossaryHost';
import { goToReport } from '../viewSwitcher';
import { EntityMentionTerm, GlossaryTermView, scrollToTurn } from './GlossaryTermView';
import { turnLabel } from './editorLogic';
import { useTermsRows } from './TermsRowsContext';
import { FILTER_AFTER, GROUP_AFTER, GROUP_HELP, GROUP_SHOWN, filterRows, groupRows, type TermRow } from './termsSection';
import { GroupHelp } from './GroupHelp';
import './glossary.css';
import { scrollWithin } from '../../../utils/scrollWithin';

export const TERMS_SECTION_ID = 'debate-terms-section';

function TurnButton({ turn }: { turn: number }) {
  return <button type="button" className="glossary-link glossary-turn-btn" aria-label={`Go to statement ${turnLabel(turn)}`} onClick={() => scrollToTurn(turn)}>{turnLabel(turn)}</button>;
}

/** `synthesisFollows` is true when the Synthesis link follows: the last item then carries its comma, so a flex gap never opens before it. */
function WhereLinks({ turns, synthesisFollows }: { turns: readonly number[]; synthesisFollows?: boolean }) {
  const { runs, more } = turnsToShow(turns);
  if (runs.length === 0) return null;
  return (
    <>
      {runs.map((r, i) => (
        <Fragment key={r.start}>
          <span className="glossary-turn-item">
            <TurnButton turn={r.start} />
            {r.end !== r.start && <>{r.end === r.start + 1 ? ', ' : '-'}<TurnButton turn={r.end} /></>}
            {(i < runs.length - 1 || (synthesisFollows && more === 0)) && ', '}
          </span>
          {/* A line may break between items (never between a link and its comma): the cell is a block at 390 (t/1660). */}
          <wbr />
        </Fragment>
      ))}
      {/* t/1690: '+14 more' is one unit that never breaks inside, and its comma carries the space before Synthesis (the cell is a block at 390, so no flex gap supplies it). */}
      {more > 0 && <span className="glossary-muted glossary-turn-item"> +{more} more{synthesisFollows && ', '}</span>}
    </>
  );
}

/** The synthesis is the Report view (t/1768): from Brief or Transcript this switches to it, then scrolls to its top. */
function scrollToSynthesis(): void {
  goToReport(el => scrollWithin(el, { block: 'start' }));
}

function SynthesisButton() {
  return <button type="button" className="glossary-link glossary-turn-btn" aria-label="Go to the synthesis" onClick={scrollToSynthesis}>Synthesis</button>;
}

/** Terms whose lowercase first letter is part of the name (Design, t/2710#3). */
const KEEP_LOWERCASE_START = new Set(['pH', 'iOS', 'iPhone', 'iPad', 'macOS', 'eBay', 'npm']);

/** t/2709: display only; the first character is upper-cased and the stored term, filter and sort keep the original. 'DeepSeek' and a leading digit come out unchanged. */
export function capitalizeFirst(s: string): string {
  if (!s || KEEP_LOWERCASE_START.has(s.split(/\s/)[0])) return s;
  const first = String.fromCodePoint(s.codePointAt(0) as number);
  return first.toUpperCase() + s.slice(first.length);
}

function Row({ row }: { row: TermRow }) {
  const first = row.turns[0];
  const shownName = capitalizeFirst(row.name);
  return (
    <li className="terms-row">
      <span className="terms-name">
        {row.fromRegistry
          ? <EntityMentionTerm entry={row.entry}>{shownName}</EntityMentionTerm>
          : <GlossaryTermView entryId={row.entry.id}>{shownName}</GlossaryTermView>}
        {row.asTerm && <span className="glossary-muted"> as “{row.asTerm}”</span>}
      </span>
      <span className="terms-first" data-label="First">{first !== undefined ? <TurnButton turn={first} /> : row.inSynthesis ? <SynthesisButton /> : <span className="glossary-muted">–</span>}</span>
      <span className="terms-count" data-label="Mentions">
        <span aria-hidden>{row.mentions}</span>
        <span className="sr-only">{row.mentions === 1 ? '1 mention' : `${row.mentions} mentions`}</span>
      </span>
      <span className="terms-where" data-label="Where">
        <WhereLinks turns={row.turns} synthesisFollows={row.inSynthesis} />
        {row.inSynthesis && <SynthesisButton />}
      </span>
    </li>
  );
}

export function DebateTermsSection() {
  const state = useTermsRows();
  const actions = useGlossaryActions();
  const headingId = useId();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const all = state?.rows ?? [];
  const filtering = query.trim().length > 0;
  const shown = useMemo(() => filterRows(all, query), [all, query]);
  const groups = useMemo(() => groupRows(shown), [shown]);
  if (all.length === 0) return null;
  const countText = filtering ? `${shown.length} of ${all.length}` : String(all.length);

  return (
    <section id={TERMS_SECTION_ID} className="terms-section" aria-labelledby={headingId}>
      <div className="terms-head">
        <h2 id={headingId}>Terms <span className="glossary-muted">{countText}</span></h2>
        {actions?.isAdmin && <button type="button" className="glossary-link" onClick={actions.openTerms}>Manage terms</button>}
      </div>
      {all.length > FILTER_AFTER && (
        <div className="terms-filter">
          <input type="text" aria-label="Filter terms" placeholder="Filter terms" value={query} onChange={(e) => setQuery(e.target.value)} />
          <span className="sr-only" role="status" aria-live="polite">{filtering ? `${shown.length} of ${all.length} terms` : ''}</span>
        </div>
      )}
      {filtering && shown.length === 0 && (
        <p className="glossary-muted">No term matches “{query.trim()}”. <button type="button" className="glossary-link" onClick={() => setQuery('')}>Clear filter</button></p>
      )}
      {groups.map(g => {
        const open = filtering || expanded.has(g.group) || g.rows.length <= GROUP_AFTER;
        const rows = open ? g.rows : g.rows.slice(0, GROUP_SHOWN);
        return (
          <div key={g.group} className="terms-group">
            <div className="terms-group-head">
              <h3>{g.label} <span className="glossary-muted">{g.rows.length}</span></h3>
              <GroupHelp label={g.label} text={GROUP_HELP[g.group]} />
            </div>
            <ul className="terms-list">
              <li className="terms-row terms-header" aria-hidden>
                <span>Term</span><span>First</span><span>Mentions</span><span>Where</span>
              </li>
              {rows.map(r => <Row key={r.entry.id} row={r} />)}
            </ul>
            {!filtering && g.rows.length > GROUP_AFTER && (
              <button type="button" className="btn btn-sm" onClick={() => setExpanded(s => { const n = new Set(s); if (n.has(g.group)) n.delete(g.group); else n.add(g.group); return n; })}>
                {open ? 'Show fewer' : `Show all ${g.rows.length}`}
              </button>
            )}
          </div>
        );
      })}
      {state?.looking && <p className="glossary-muted" role="status">Looking for organizations and people…</p>}
      {state?.lookupFailed && (
        <p className="glossary-muted" role="alert">Couldn’t look up organizations and people for this debate. <button type="button" className="glossary-link" onClick={state.retry}>Try again</button></p>
      )}
    </section>
  );
}
