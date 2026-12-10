// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/809 (spec docs/ux/debate-synthesis-v2.md §3-§8, §12): the synthesis "sponsor briefing" panel.
// Presentational only: every join, label and rule is in synthesisView.ts, placement and state in
// SynthesisTop.tsx. Share, Export brief, Run another round and Debate this are not rendered:
// nothing in the page can call them (listed in the PR). The panel has no inner scroll box.

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Check } from 'lucide-react';
import type { CampRef, DisputeCardView, StripLegendItem, StripSegment, StrongestArgumentsCamp, SynthesisView } from '@lib/debate/synthesisView';
import { readCheckedQuestions, writeCheckedQuestions } from './synthesisStorage';
import { synthesisFindTabAt, type SynthesisTab } from './synthesisFind';
import { buildDisputeLinkIndex, cruxChipText, questionChipText, EMPTY_LINKS, type DisputeLinkIndex } from './synthesisDisputeLinks';
import { CampText } from './campText';
import type { TranscriptEntry } from '@lib/debate/types';
import { refsForStatement } from './synthesisSourceRefs';
import { SynthesisSourcesDrawer } from './SynthesisSourcesDrawer';
import { drewOnLinkText, drewOnLinkLabel } from './synthesisSourcesText';
import { setTurnCollapsed } from './turnCollapse';
import { scrollWithin } from '../../utils/scrollWithin';
import { PERSPECTIVE_ORDER, type PerspectiveCamp } from '@lib/electron-shared/perspectiveProfiles';
import { PerspectiveChip } from './PerspectiveCard';
import { StrongerPill } from './DisputeReason';
import { WhyContext, WhyTab } from './WhyTab';
import { useWhyGrounding, type WhyState } from './whyGrounding';
import { reasonBody } from './disputeReasonText';
import { countOccurrences } from './utils';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { FindContext, type PanelFind } from './panelFindContext';
import './SynthesisPanel.css';

export type { PanelFind };

/** One highlightable string; `k` is its key in synthesisFindTexts. Camp names are in the camp's colour (t/846, §13.8). */
function Hl({ k, text, plain = false }: { k: string; text: string; plain?: boolean }) {
  const f = useContext(FindContext);
  return <CampText text={text} glossary={!plain} find={f && f.query ? { query: f.query, offset: f.offsets.get(k) ?? 0, current: f.current } : undefined} />;
}

/** While a find is active every expander is open, so each counted match has an element. */
function useFindOpen(): boolean {
  return !!useContext(FindContext)?.query;
}

/** t/824 (spec §13.2): opens the New Debate dialog with a question prefilled; absent = no button. */
const DebateTopicContext = createContext<((topic: string) => void) | null>(null);

/** t/1201: opens the 'What this drew on' drawer for a statement. Absent (no transcript) = no links. */
interface DrewOnApi { transcript: readonly TranscriptEntry[]; open: (entryId: string, opener: HTMLElement) => void }
const DrewOnContext = createContext<DrewOnApi | null>(null);

/** The link on a dispute position or Strongest argument; hidden when there is no statement to open (nothing implied). */
function DrewOnLink({ entryId, camp, statementLabel }: { entryId: string; camp: string; statementLabel?: string }) {
  const api = useContext(DrewOnContext);
  const refs = api ? refsForStatement(api.transcript, entryId) : null;
  if (!api || !refs) return null;
  return (
    <button type="button" className="syn-link-chip syn-drew-link" aria-haspopup="dialog" aria-label={drewOnLinkLabel(camp, statementLabel)}
      onClick={e => api.open(entryId, e.currentTarget)}>
      {drewOnLinkText(refs.shown.length + refs.more)}
    </button>
  );
}

/** The debate the panel belongs to, so Show in transcript can open a collapsed statement (t/848). */
const DebateIdContext = createContext<string | null>(null);

function DebateThisQuestion({ text }: { text: string }) {
  const open = useContext(DebateTopicContext);
  if (!open) return null;
  return (
    <button type="button" className="btn btn-ghost btn-xs syn-debate" aria-label={`Debate this question: ${text}`} onClick={() => open(text)}>
      Debate this question
    </button>
  );
}

/** t/1165: the dispute the Cruxes and Open questions tabs are filtered to (null: all), and how items link to disputes. */
interface DisputeFilter { filter: string | null; index: DisputeLinkIndex; show: (n: string, tab: 'cruxes' | 'open-questions') => void; clear: () => void }
const DisputeFilterContext = createContext<DisputeFilter>({ filter: null, index: EMPTY_LINKS, show: () => {}, clear: () => {} });

/** The 'no dispute' tag: only in a debate that has some links, on an item that has none. */
function NoDisputeTag({ item }: { item: unknown }) {
  const { index } = useContext(DisputeFilterContext);
  if (!index.any || index.resolve(item)) return null;
  return <span className="syn-no-dispute">no dispute</span>;
}

/** 'Showing items for D1 · Show all', above a filtered list. */
function FilterBar({ n, note }: { n: string; note?: string }) {
  const { clear } = useContext(DisputeFilterContext);
  return (
    <p className="syn-filter-bar" role="status">
      <span>Showing items for <strong>{n}</strong></span>
      {note && <span className="syn-filter-note">{note}</span>}
      <button type="button" className="btn btn-ghost syn-inline" onClick={clear}>Show all</button>
    </p>
  );
}

/** t/823 (spec §13.1): every D# in the panel links to its dispute card and shows the question. */
interface DisputeLinks { points: Map<string, string>; jump: (n: string) => void }
const DisputeLinksContext = createContext<DisputeLinks | null>(null);

/** A D# as a link. `block` fills its parent (a strip segment); otherwise it sits inline in text. `label` replaces the visible text (the strip says 'Dispute D1', t/1759). */
function DisputeRef({ n, block = false, label, fullName }: { n: string; block?: boolean; label?: string; fullName?: string }) {
  const ctx = useContext(DisputeLinksContext);
  const tipId = useId();
  const point = ctx?.points.get(n);
  if (!ctx || !point) return <>{label ?? n}</>;
  return (
    <span className={block ? 'syn-ref syn-ref-block' : 'syn-ref'}>
      <a
        href={`#syn-dispute-${n}`}
        className="syn-ref-link"
        aria-describedby={tipId}
        aria-label={fullName}
        title={fullName}
        onClick={e => { e.preventDefault(); ctx.jump(n); }}
      >{label ?? n}</a>
      <span id={tipId} role="tooltip" className="syn-tip">{point}</span>
    </span>
  );
}

/** Text with D# tokens turned into links ("Settles D1, D2"). */
function WithDisputeRefs({ text }: { text: string }) {
  return <>{text.split(/(D\d+)/).map((part, i) => (/^D\d+$/.test(part) ? <DisputeRef key={i} n={part} /> : part))}</>;
}

/** t/1679: the find bar has a match in this dispute's reason (shown in the winner's popover), so the popover opens for it. */
function findHitsReason(find: PanelFind | null, d: DisputeCardView): boolean {
  return !!find?.query && !!d.why && countOccurrences(reasonBody(d.why), find.query) > 0;
}

/** Under 480px every dispute row starts collapsed (the first would push the tab bar two screens down); wider, the first starts open. Read once, when the panel mounts. */
function isPhone(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(max-width: 480px)').matches === true;
}

const campClass = (id: string): string =>
  id === 'accelerationist' ? 'syn-camp-acc' : id === 'safetyist' ? 'syn-camp-saf' : id === 'skeptic' ? 'syn-camp-skp' : 'syn-camp-other';

const isPerspectiveCamp = (id: string): id is PerspectiveCamp => (PERSPECTIVE_ORDER as readonly string[]).includes(id);

/** t/1398 (D-36 A): a camp chip opens the 'About this perspective' card; a camp outside the three stays a plain chip. */
function CampChip({ camp }: { camp: CampRef }) {
  if (isPerspectiveCamp(camp.id)) {
    return (
      <PerspectiveChip camp={camp.id} className={`syn-camp-chip ${campClass(camp.id)}`}>
        <span className="syn-camp-dot" aria-hidden="true" />
        {camp.label}
      </PerspectiveChip>
    );
  }
  return (
    <span className={`syn-camp-chip ${campClass(camp.id)}`}>
      <span className="syn-camp-dot" aria-hidden="true" />
      {camp.label}
    </span>
  );
}

/** First 3 items, then a button. */
function Capped<T>({ items, render, listClass, showAll, showMore, tag = 'ul', onShowFewer }: {
  items: T[];
  render: (item: T, i: number) => React.ReactNode;
  listClass: string;
  /** Button text when collapsed: "Show all N points" (gets the total). */
  showAll?: (total: number) => string;
  /** Button text when collapsed: "Show N more cruxes" (gets the hidden count). */
  showMore?: (hidden: number) => string;
  tag?: 'ul' | 'div';
  /** Called when "Show fewer" is pressed (a parent may reset its own per-row state). */
  onShowFewer?: () => void;
}) {
  const [picked, setPicked] = useState(false);
  const findOpen = useFindOpen();
  const open = picked || findOpen;
  const listId = useId();
  const hidden = items.length - 3;
  const shown = open || hidden <= 0 ? items : items.slice(0, 3);
  const Tag = tag;
  return (
    <>
      <Tag id={listId} className={listClass}>{shown.map(render)}</Tag>
      {hidden > 0 && (
        <button type="button" className="btn btn-ghost syn-more" aria-expanded={open} aria-controls={listId} onClick={() => { if (picked) onShowFewer?.(); setPicked(o => !o); }}>
          {open ? 'Show fewer' : showAll ? showAll(items.length) : showMore ? showMore(hidden) : `Show ${hidden} more`}
        </button>
      )}
    </>
  );
}

/** True while the window is under 480 px wide (reactive, unlike isPhone, which is read once). */
function useUnder480(): boolean {
  const query = '(max-width: 479px)';
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(query).matches === true);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return narrow;
}

function OutcomeStrip({ strip }: { strip: NonNullable<SynthesisView['strip']> }) {
  // Four or more segments under 480 px are too narrow for 'Dispute D4': all of them read 'D4' (never mixed in one strip); the full name stays in the link's name and title (Design p/14#477).
  const short = useUnder480() && strip.segments.length >= 4;
  const seg = (s: StripSegment) => (
    <li
      key={s.n}
      className={`syn-seg ${s.outcome === 'camp' && s.camp ? `syn-seg-camp ${campClass(s.camp.id)}` : 'syn-seg-unresolved'}`}
      data-no-verdict={s.noVerdict || undefined}
    ><DisputeRef n={s.n} block label={short ? s.n : `Dispute ${s.n}`} fullName={short ? `Dispute ${s.n}` : undefined} /></li>
  );
  const dot = (l: StripLegendItem) => (
    <li key={l.key} className="syn-legend-item">
      <span className={`syn-legend-swatch ${l.key === 'unresolved' || l.key === 'none' ? 'syn-seg-unresolved' : `syn-seg-camp ${campClass(l.key)}`}`} aria-hidden="true" />
      <CampText text={l.label} /> <strong>{l.count}</strong>
    </li>
  );
  return (
    <div className="syn-strip">
      <h4 className="syn-strip-heading">{strip.heading}</h4>
      <div role="group" aria-label={strip.ariaLabel}>
        <ol className="syn-strip-bar">{strip.segments.map(seg)}</ol>
      </div>
      {!strip.pending && <ul className="syn-legend">{strip.legend.map(dot)}</ul>}
    </div>
  );
}

/** t/1679: the chips of a row's header: the type chip with its qualifier, then the verdict chip when the row is not showing the verdict on the winning pill. */
function DisputeHeaderChips({ d, chipInHeader }: { d: DisputeCardView; chipInHeader: boolean }) {
  const v = d.verdict;
  return (
    <span className="syn-dispute-chips">
      {(d.type || d.about) && (
        <span className="syn-dispute-qual">
          {d.type && <span className="syn-type-chip" data-type={d.type.raw}>{d.type.label}</span>}
          {d.about && <span className="syn-about-inline">{d.about}</span>}
        </span>
      )}
      {chipInHeader && (v.kind === 'camp' && v.camp
        ? <span className={`syn-verdict-chip ${campClass(v.camp.id)}`}>{v.camp.label} stronger</span>
        : <span className="syn-verdict-chip syn-verdict-none">{v.kind === 'none' ? 'No verdict' : 'Unresolved'}</span>)}
    </span>
  );
}

/** t/1154: one dispute as a row: id, question, type and verdict chips; opening it shows what Read both sides showed
 *  (the reason, and each camp's position with its Show in transcript link). The open state is the panel's, so a D# link
 *  and Expand all can open rows. */
function DisputeRow({ d, open, onToggle }: { d: DisputeCardView; open: boolean; onToggle: () => void }) {
  const findOpen = useFindOpen();
  const find = useContext(FindContext);
  const shown = open || findOpen;
  const bodyId = useId();
  const v = d.verdict;
  // t/1679: with the positions visible, the winning position's own pill carries the verdict; otherwise (collapsed row, Unresolved, No verdict, or the camp has no
  // position here) the header chip does.
  const winner = v.kind === 'camp' && v.camp ? d.positions.findIndex(p => p.camp.id === v.camp!.id) : -1;
  const chipInHeader = !(shown && winner >= 0);
  return (
    <article className="syn-dispute" data-dispute={d.n} data-open={shown || undefined}>
      <h4 id={`syn-dispute-${d.n}`} tabIndex={-1} data-dispute-heading={d.n} className="syn-dispute-q">
        <button type="button" className="syn-dispute-toggle" aria-expanded={shown} aria-controls={bodyId} onClick={onToggle}>
          <span className="syn-dispute-caret" aria-hidden="true">{shown ? '▾' : '▸'}</span>
          <span className="syn-dispute-n">{d.n}</span>
          <span className="syn-dispute-text"><Hl k={`${d.n}.point`} text={d.point} plain /></span>
          <DisputeHeaderChips d={d} chipInHeader={chipInHeader} />
        </button>
      </h4>
      <DisputeLinkChips n={d.n} />
      <div id={bodyId} className="syn-dispute-body" hidden={!shown}>
        {d.positions.length > 0 && (
          <div className="syn-positions">
            {d.positions.map((p, i) => (
              <div key={i} className="syn-position">
                {i === winner
                  ? <StrongerPill camp={p.camp.label} campClass={campClass(p.camp.id)} hasReason={!!d.why} findHit={findHitsReason(find, d)}><Hl k={`${d.n}.why`} text={reasonBody(d.why ?? '')} /></StrongerPill>
                  : <CampChip camp={p.camp} />}
                <p><Hl k={`${d.n}.pos${i}`} text={p.stance} /></p>
                {p.sourceEntryId && <TranscriptLink entryId={p.sourceEntryId} text={p.stance} />}
                {p.sourceEntryId && <DrewOnLink entryId={p.sourceEntryId} camp={p.camp.label} statementLabel={p.statementLabel} />}
              </div>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

/** t/1165: 'Crux C1' and 'N open questions' on a row, only for the links the data has; each opens its tab filtered to this dispute. */
function DisputeLinkChips({ n }: { n: string }) {
  const { index, show } = useContext(DisputeFilterContext);
  const cruxes = index.cruxesByDispute.get(n) ?? [];
  const questions = index.questionsByDispute.get(n) ?? 0;
  if (cruxes.length === 0 && questions === 0) return null;
  return (
    <div className="syn-dispute-links">
      {cruxes.length > 0 && (
        <button type="button" className="syn-link-chip" aria-label={`${cruxChipText(cruxes)}: show it in the Cruxes tab, filtered to ${n}`} onClick={() => show(n, 'cruxes')}>{cruxChipText(cruxes)}</button>
      )}
      {questions > 0 && (
        <button type="button" className="syn-link-chip" aria-label={`${questionChipText(questions)}: show them in the Open questions tab, filtered to ${n}`} title="Linked by the model; some links may be missing or wrong." onClick={() => show(n, 'open-questions')}>{questionChipText(questions)}</button>
      )}
    </div>
  );
}

/** "What is disputed (N)": the dispute rows, under the bottom line and above the tab bar. */
function ContestedRows({ disputes, id, open, onToggle, onSetAll }: {
  disputes: DisputeCardView[]; id: string; open: Set<string>; onToggle: (n: string) => void; onSetAll: (all: boolean) => void;
}) {
  const allOpen = disputes.every(d => open.has(d.n));
  return (
    <section aria-labelledby={id}>
      <div className="syn-contested-head">
        <h3 id={id} data-syn-heading="disputes" tabIndex={-1} className="syn-h">What is disputed ({disputes.length})</h3>
        <button type="button" className="btn btn-ghost syn-inline" onClick={() => onSetAll(!allOpen)}>{allOpen ? 'Collapse all' : 'Expand all'}</button>
      </div>
      <div className="syn-disputes">{disputes.map(d => <DisputeRow key={d.n} d={d} open={open.has(d.n)} onToggle={() => onToggle(d.n)} />)}</div>
    </section>
  );
}

function OpenQuestionsFilter() {
  const { filter } = useContext(DisputeFilterContext);
  return filter ? <FilterBar n={filter} note="Linked by the model; some links may be missing or wrong." /> : null;
}

function OpenQuestions({ groups: allGroups, debateId }: { groups: SynthesisView['openQuestionGroups']; debateId: string }) {
  const { filter, index } = useContext(DisputeFilterContext);
  const groups = filter ? allGroups.map(g => ({ ...g, questions: g.questions.filter(q => index.resolve(q) === filter) })).filter(g => g.questions.length > 0) : allGroups;
  const [checked, setChecked] = useState<Set<string>>(() => readCheckedQuestions(debateId));
  const toggle = useCallback((id: string) => {
    setChecked(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      writeCheckedQuestions(debateId, next);
      return next;
    });
  }, [debateId]);
  const list = (qs: { id: string; text: string }[]) => (
    <ul className="syn-questions">
      {qs.map(q => {
        const id = `synthesisV2.questions.${debateId}.${q.id}`;
        return (
          <li key={q.id} className="syn-question">
            <input id={id} type="checkbox" checked={checked.has(q.id)} onChange={() => toggle(q.id)} />
            <label htmlFor={id}><Hl k={q.id} text={q.text} plain /></label>
            <NoDisputeTag item={q} />
            <DebateThisQuestion text={q.text} />
          </li>
        );
      })}
    </ul>
  );
  if (groups.length === 0) return null;
  if (groups.length === 1 && groups[0].theme === null) return list(groups[0].questions);
  return (
    <div className="syn-question-groups">
      {groups.map((g, i) => g.theme === null
        ? <div key={i} className="syn-question-ungrouped">{list(g.questions)}</div>
        : <fieldset key={i} className="syn-question-group"><legend>{g.theme}</legend>{list(g.questions)}</fieldset>)}
    </div>
  );
}

export type SectionKey = 'common-ground' | 'disputes' | 'strongest-arguments' | 'why' | 'cruxes' | 'open-questions' | 'next-moves';

function SectionHead({ id, sectionKey, text, intro }: { id: string; sectionKey: SectionKey; text: string; intro: string }) {
  return (
    <>
      <h3 id={id} data-syn-heading={sectionKey} tabIndex={-1} className="syn-h">{text}</h3>
      <p className="syn-intro">{intro}</p>
    </>
  );
}

/** What the closed synthesis hides, in the jump links' own counts: "Conclusions, Common ground (3), Disputes (4)" (t/1325). */
export function collapsedSummary(view: SynthesisView): string {
  const parts = [...(view.bottomLine.paragraph ? ['Conclusions'] : []), ...view.nav.map(n => `${n.label} (${n.count})`)];
  return parts.join(', ');
}

/** t/1325 (Design): the title is the collapse/expand control, a heading with one button (caret + title). The Collapse synthesis and
 *  Export brief buttons are gone from this row (Export brief is More > Export > Markdown, and stays at the foot of the synthesis). */
function PanelHeader({ view, ids, collapsed, bodyId, onJump, onSkip, onToggle, notice }: {
  view: SynthesisView; ids: Record<SectionKey, string>; collapsed: boolean; bodyId: string; notice?: React.ReactNode;
  onJump: (k: SectionKey) => void; onSkip?: () => void; onToggle?: () => void;
}) {
  return (
    <header className="syn-header">
      <h2 className="syn-heading" data-syn-title="" tabIndex={-1}>
        {onToggle ? (
          <button type="button" className="syn-title-toggle" aria-expanded={!collapsed} aria-controls={bodyId} onClick={onToggle}>
            <span className="syn-title-caret" aria-hidden="true">▸</span>
            Debate synthesis
          </button>
        ) : 'Debate synthesis'}
      </h2>
      {collapsed && <p className="syn-collapsed-summary">{collapsedSummary(view)}</p>}
      {notice}
      {(view.nav.length > 0 || onSkip) && (
        <nav className="syn-nav" aria-label="Synthesis sections">
          {onSkip && (
            <a href="#debate-transcript" className="syn-nav-link" onClick={e => { e.preventDefault(); onSkip(); }}>
              Skip to transcript
            </a>
          )}
          {/* A nav key this panel has no section for (a newer builder) is skipped, never a dead link. */}
          {!collapsed && view.nav.filter(n => Object.hasOwn(ids, n.key)).map(n => (
            <a key={n.key} href={`#${ids[n.key]}`} className="syn-nav-link"
              onClick={e => { e.preventDefault(); onJump(n.key); }}>
              {n.label} <span className="syn-nav-count">({n.count})</span>
            </a>
          ))}
        </nav>
      )}
    </header>
  );
}

function BottomLineText({ view, collapsed }: { view: SynthesisView; collapsed: boolean }) {
  const [picked, setPicked] = useState(false);
  const findOpen = useFindOpen();
  const readMore = picked || findOpen;
  const readMoreId = useId();
  const bl = view.bottomLine;
  if (!bl.paragraph) return null;
  return (
    <p className="syn-bottom">
      <Hl k="bl" text={bl.paragraph} />
      {!collapsed && bl.more && <span id={readMoreId} hidden={!readMore}> <Hl k="blmore" text={bl.more} /></span>}
      {!collapsed && bl.more && (
        <>
          {' '}
          <button type="button" className="btn btn-ghost syn-inline" aria-expanded={readMore} aria-controls={readMoreId} onClick={() => setPicked(r => !r)}>
            {readMore ? 'Read less' : 'Read more'}
          </button>
        </>
      )}
    </p>
  );
}

function BottomLineCard({ view, collapsed }: { view: SynthesisView; collapsed: boolean }) {
  const bl = view.bottomLine;
  return (
    <section className="syn-card" aria-label="Conclusions">
      <h3 className="syn-h">Conclusions</h3>
      <BottomLineText view={view} collapsed={collapsed} />
      {!collapsed && bl.decisiveCrux && <p className="syn-crux-line"><strong>Decisive crux.</strong> <Hl k="crux" text={bl.decisiveCrux} /></p>}
      {!collapsed && view.strip && <h4 className="syn-disputes-label">Disputes</h4>}
      {!collapsed && view.strip && <OutcomeStrip strip={view.strip} />}
      {!collapsed && bl.settleByLayer.length > 0 && (
        <div className="syn-settle">
          <ul>
            {bl.settleByLayer.map(r => (
              <li key={r.layer}>
                <span>(<WithDisputeRefs text={r.ids.join(', ')} />) {r.ids.length === 1 ? 'is a dispute' : 'are disputes'} about <strong>{r.layer}</strong> which can be resolved via {r.resolution}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function NextMoves({ moves, id }: { moves: SynthesisView['nextMoves']; id: string }) {
  return (
    <section aria-labelledby={id}>
      <h3 id={id} data-syn-heading="next-moves" tabIndex={-1} className="syn-h">Next moves</h3>
      <div className="syn-moves">
        {moves.map((m, i) => (
          <div key={m.kind} className="syn-move">
            <div className="syn-move-title"><Hl k={`move${i}.title`} text={m.title} /></div>
            <span className="syn-move-chip"><WithDisputeRefs text={m.chip} /></span>
            {m.context && <p className="syn-move-ctx"><Hl k={`move${i}.ctx`} text={m.context} /></p>}
            {m.body && <p><Hl k={`move${i}.body`} text={m.body} /></p>}
          </div>
        ))}
      </div>
    </section>
  );
}

function CommonGround({ agreements, id }: { agreements: SynthesisView['agreements']; id: string }) {
  return (
    <section aria-labelledby={id}>
      <SectionHead id={id} sectionKey="common-ground" text="Common ground" intro="Points all camps accept." />
      {agreements.items.length > 0 ? (
        <Capped
          items={agreements.items}
          listClass="syn-agree"
          showAll={n => `Show all ${n} points`}
          render={(t, i) => (
            <li key={i} className="syn-agree-item"><Check size={16} aria-hidden="true" className="syn-check" /><span><Hl k={`ag${i}`} text={t} /></span></li>
          )}
        />
      ) : (
        <p className="syn-unreadable">Agreements couldn&apos;t be read for this synthesis.</p>
      )}
    </section>
  );
}

/** t/829 (spec §13.7), t/1366: one crux card. "If yes / If no" sit behind the label row ("C1 Empirical"), which is the expand
 *  control (caret, id, type, one 44px button); the question and "Debate this question" never move into the closed part. A card
 *  with neither line has a plain label row. A find match inside opens it. */
function CruxCard({ crux, open, onToggle }: { crux: SynthesisView['cruxes'][number]; open: boolean; onToggle: () => void }) {
  const findOpen = useFindOpen();
  const detailsId = useId();
  const hasDetails = !!(crux.ifYes || crux.ifNo);
  const shown = hasDetails && (open || findOpen);
  const label = (
    <>
      {hasDetails && <span className="syn-crux-caret" aria-hidden="true">▸</span>}
      <span className="syn-crux-n">{crux.n}</span>
      {crux.typeLabel && <span className="syn-type-chip" data-type={crux.rawType ?? undefined}>{crux.typeLabel}</span>}
    </>
  );
  return (
    <div className="syn-crux">
      {hasDetails
        ? <button type="button" className="syn-crux-label syn-crux-toggle" aria-label={`${crux.n}${crux.typeLabel ? ` ${crux.typeLabel}` : ''} details`} aria-expanded={shown} aria-controls={detailsId} onClick={onToggle}>{label}</button>
        : <div className="syn-crux-label">{label}</div>}
      <p><Hl k={crux.n} text={crux.question} /> <NoDisputeTag item={crux} /></p>
      {shown && (
        <div id={detailsId} className="syn-crux-details">
          {crux.ifYes && <p><strong>If yes:</strong> <Hl k={`${crux.n}.yes`} text={crux.ifYes} /></p>}
          {crux.ifNo && <p><strong>If no:</strong> <Hl k={`${crux.n}.no`} text={crux.ifNo} /></p>}
        </div>
      )}
      <div className="syn-crux-actions"><DebateThisQuestion text={crux.question} /></div>
    </div>
  );
}

function Cruxes({ cruxes: allCruxes, id }: { cruxes: SynthesisView['cruxes']; id: string }) {
  const { filter, index } = useContext(DisputeFilterContext);
  const cruxes = filter ? allCruxes.filter(c => index.resolve(c) === filter) : allCruxes;
  const [openDetails, setOpenDetails] = useState<Set<string>>(new Set());
  const toggle = (n: string) => setOpenDetails(prev => {
    const next = new Set(prev);
    if (next.has(n)) next.delete(n); else next.add(n);
    return next;
  });
  return (
    <section aria-labelledby={id}>
      <SectionHead id={id} sectionKey="cruxes" text="Cruxes" intro="Answer one of these and a position should move." />
      {filter && <FilterBar n={filter} />}
      <Capped
        items={cruxes}
        tag="div"
        listClass="syn-cruxes"
        showMore={n => `Show ${n} more cruxes`}
        onShowFewer={() => setOpenDetails(new Set())}
        render={c => <CruxCard key={c.n} crux={c} open={openDetails.has(c.n)} onToggle={() => toggle(c.n)} />}
      />
    </section>
  );
}

/** t/825 (spec §13.3): "Show in transcript" scrolls to the statement and flashes it. t/848 (§13.9): a statement
 *  collapsed under the t/783 rule is opened first (recorded as the user's own choice, like the caret). */
function showInTranscript(entryId: string, debateId: string | null): void {
  if (debateId) setTurnCollapsed(debateId, entryId, false);
  // One frame for the opened card to lay out before scrolling to it.
  window.requestAnimationFrame(() => {
    const el = document.getElementById(`debate-entry-${entryId}`);
    if (!el) return;
    scrollWithin(el, { block: 'center' });
    el.classList.add('syn-flash');
    window.setTimeout(() => el.classList.remove('syn-flash'), 2000);
  });
}

/** The muted "Show in transcript" link; its aria-label starts with the first words of the text it belongs to. */
function TranscriptLink({ entryId, text }: { entryId: string; text: string }) {
  const debateId = useContext(DebateIdContext);
  return (
    <a href={`#debate-entry-${entryId}`} className="syn-arg-link"
      aria-label={`Show in transcript: ${text.split(/\s+/).slice(0, 6).join(' ')}`}
      onClick={e => { e.preventDefault(); showInTranscript(entryId, debateId); }}>
      Show in transcript
    </a>
  );
}

function argumentLine(a: StrongestArgumentsCamp['items'][number]): string | null {
  const parts = [a.supportedBy > 0 && `Supported by ${a.supportedBy}`, a.challengedBy > 0 && `Challenged by ${a.challengedBy}`].filter(Boolean);
  if (parts.length > 0) return parts.join(' · ');
  return a.engages > 0 ? `Engages ${a.engages} other argument${a.engages === 1 ? '' : 's'}` : null;
}

/** One muted line naming the camps with no strongest argument: 'No strongest argument from Safetyist or Skeptic.' */
function NoStrongestNote({ camps }: { camps: { camp: { label: string }; items: unknown[] }[] }) {
  const none = camps.filter(c => c.items.length === 0).map(c => c.camp.label);
  if (none.length === 0) return null;
  return (
    <p className="syn-arg-none">
      <CampText text={`No strongest argument from ${none.join(' or ')}.`} />
    </p>
  );
}

function ArgumentList({ c }: { c: StrongestArgumentsCamp }) {
  return (
    <ol className="syn-arg-list">
      {c.items.map(a => {
        const line = argumentLine(a);
        return (
          <li key={a.id} className="syn-arg">
            <p><Hl k={`arg.${c.camp.id}.${a.id}`} text={a.text} /></p>
            {line && <p className="syn-arg-meta">{line}</p>}
            <TranscriptLink entryId={a.sourceEntryId} text={a.text} />
            <DrewOnLink entryId={a.sourceEntryId} camp={c.camp.label} />
          </li>
        );
      })}
    </ol>
  );
}

/** The camp whose argument holds find match number `current` (null: the match is elsewhere). Offsets are the start index of each
 *  keyed text that has matches, in document order, so the key with the greatest offset not above `current` owns it. */
function campOfFindMatch(find: PanelFind | null): string | null {
  if (!find?.query || find.current < 0) return null;
  let owner: string | null = null; let best = -1;
  for (const [key, start] of find.offsets) if (start <= find.current && start >= best) { best = start; owner = key; }
  return owner?.startsWith('arg.') ? owner.split('.')[1] : null;
}

/** t/1370 (Design spec): a camp switch (segmented pills, one per camp that has arguments, in camp order) over one camp's list.
 *  One camp with arguments: no switch, just its chip and list. Find moves to the camp that holds the current match. */
function StrongestArguments({ camps, id }: { camps: SynthesisView['strongestArguments']; id: string }) {
  const base = useId();
  const find = useContext(FindContext);
  const withItems = camps.filter(c => c.items.length > 0);
  const [picked, setPicked] = useState<string | null>(null);
  const [seenFind, setSeenFind] = useState('');
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const findKey = find?.query ? `${find.query}#${find.current}` : '';
  if (findKey !== seenFind) {
    setSeenFind(findKey);
    const camp = campOfFindMatch(find);
    if (camp && withItems.some(c => c.camp.id === camp)) setPicked(camp);
  }
  const selected = withItems.find(c => c.camp.id === picked) ?? withItems[0];
  const select = (idx: number) => { setPicked(withItems[idx].camp.id); tabRefs.current[idx]?.focus(); };
  const onKey = (e: React.KeyboardEvent, idx: number) => {
    const n = withItems.length;
    const next = e.key === 'ArrowRight' ? (idx + 1) % n : e.key === 'ArrowLeft' ? (idx - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    select(next);
  };
  return (
    <section aria-labelledby={id}>
      <SectionHead id={id} sectionKey="strongest-arguments" text="Strongest arguments" intro="The best-engaged arguments from each camp. Strength is the model's estimate." />
      {withItems.length === 0 && (
        <div className="syn-arg-camps">
          {camps.map(c => (
            <section key={c.camp.id} className="syn-arg-camp" aria-label={`Strongest arguments: ${c.camp.label}`}>
              <CampChip camp={c.camp} />
              <p className="syn-arg-none"><CampText text={`No argument from ${c.camp.label} was supported or challenged by another.`} /></p>
            </section>
          ))}
        </div>
      )}
      {withItems.length === 1 && selected && (
        <section className="syn-arg-camp" aria-label={`Strongest arguments: ${selected.camp.label}`}>
          <CampChip camp={selected.camp} />
          <ArgumentList c={selected} />
        </section>
      )}
      {/* The note keys on the debate's camps, not on which have arguments: 3 camps and 1 with arguments names the other two (Design p/14#353).
          A debate that really has one camp has no one to name. */}
      {withItems.length === 1 && camps.length > 1 && <NoStrongestNote camps={camps} />}
      {withItems.length > 1 && selected && (
        <>
          <div role="tablist" aria-label="Strongest arguments by camp" className="debate-mode-group syn-arg-tabs">
            {withItems.map((c, i) => {
              const on = c.camp.id === selected.camp.id;
              return (
                <button
                  key={c.camp.id} ref={el => { tabRefs.current[i] = el; }} type="button" role="tab" id={`${base}-tab-${c.camp.id}`}
                  aria-selected={on} aria-controls={`${base}-panel`} tabIndex={on ? 0 : -1}
                  className={`debate-mode-seg syn-arg-tab ${campClass(c.camp.id)}${on ? ' debate-mode-seg-active' : ''}`}
                  onClick={() => setPicked(c.camp.id)} onKeyDown={e => onKey(e, i)}
                >
                  <span className="syn-camp-dot" aria-hidden="true" />{c.camp.label} ({c.items.length})
                </button>
              );
            })}
          </div>
          {withItems.length < camps.length && <NoStrongestNote camps={camps} />}
          <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${selected.camp.id}`} className="syn-arg-camp">
            <ArgumentList c={selected} />
          </div>
        </>
      )}
    </section>
  );
}

const TAB_ORDER: SynthesisTab[] = ['common-ground', 'strongest-arguments', 'why', 'cruxes', 'open-questions', 'next-moves'];
/** `short` is shown under 480px (the tab bar scrolls sideways there). Each tab's aria-label is the full label and the
 *  count at every width: under 480px the full label is display:none, so without it the name would be only the count. */
const TAB_LABEL: Record<SynthesisTab, { full: string; short: string }> = {
  'common-ground': { full: 'Common ground', short: 'Common ground' },
  'strongest-arguments': { full: 'Strongest arguments', short: 'Arguments' },
  why: { full: 'Why', short: 'Why' },
  cruxes: { full: 'Cruxes', short: 'Cruxes' },
  'open-questions': { full: 'Open questions', short: 'Open' },
  'next-moves': { full: 'Next moves', short: 'Next' },
};

interface TabInfo { key: SynthesisTab; count: number | null }

/** The tabs this synthesis has: a tab with nothing in it is not shown. */
function tabsOf(view: SynthesisView, filter: string | null, index: DisputeLinkIndex, why: WhyState): TabInfo[] {
  const navCount = (k: string) => view.nav.find(n => n.key === k)?.count ?? null;
  const has: Record<SynthesisTab, [boolean, number | null]> = {
    'common-ground': [view.agreements.items.length > 0 || view.agreements.unreadable, view.agreements.items.length || null],
    'strongest-arguments': [view.strongestArguments.length > 0, navCount('strongest-arguments')],
    // t/1683: no count while the taxonomy loads; hidden with no grounding data (a ready state with no camp nodes counts as none).
    why: [why.status === 'loading' || (why.status === 'ready' && why.camps.length > 0), why.status === 'ready' ? why.total : null],
    cruxes: [view.cruxes.length > 0, filter ? view.cruxes.filter(c => index.resolve(c) === filter).length : view.cruxes.length],
    'open-questions': [view.openQuestions.length > 0, filter ? (index.questionsByDispute.get(filter) ?? 0) : view.openQuestions.length],
    'next-moves': [view.nextMoves.length > 0, view.nextMoves.length],
  };
  return TAB_ORDER.filter(k => has[k][0]).map(k => ({ key: k, count: has[k][1] }));
}

function TabBar({ tabs, selected, baseId, onSelect }: { tabs: TabInfo[]; selected: SynthesisTab; baseId: string; onSelect: (k: SynthesisTab, focus?: boolean) => void }) {
  const barRef = useRef<HTMLDivElement>(null);
  // On a phone the bar scrolls sideways: keep the selected tab in view (t/1154). Only the bar scrolls, never the page.
  useEffect(() => {
    const bar = barRef.current;
    const tab = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!bar || !tab) return;
    if (tab.offsetLeft < bar.scrollLeft) bar.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = tab.offsetLeft + tab.offsetWidth - bar.clientWidth;
  }, [selected]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = tabs.findIndex(t => t.key === selected);
    const next = e.key === 'ArrowRight' ? (i + 1) % tabs.length
      : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length
      : e.key === 'Home' ? 0
      : e.key === 'End' ? tabs.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    onSelect(tabs[next].key, true);
  };
  return (
    <div ref={barRef} className="syn-tabs" role="tablist" aria-label="Synthesis sections" onKeyDown={onKeyDown}>
      {tabs.map(t => {
        const on = t.key === selected;
        const label = TAB_LABEL[t.key];
        return (
          <button key={t.key} type="button" role="tab" id={`${baseId}-tab-${t.key}`} className="syn-tab" aria-selected={on}
            aria-label={t.count !== null ? `${label.full} (${t.count})` : label.full}
            aria-controls={`${baseId}-panel-${t.key}`} tabIndex={on ? 0 : -1} data-tab={t.key} onClick={() => onSelect(t.key)}>
            <span className="syn-tab-full">{label.full}</span><span className="syn-tab-short" aria-hidden="true">{label.short}</span>
            {t.count !== null && <span className="syn-tab-count"> ({t.count})</span>}
          </button>
        );
      })}
    </div>
  );
}

function TabPane({ tab, view, ids, debateId }: { tab: SynthesisTab; view: SynthesisView; ids: Record<SectionKey, string>; debateId: string }) {
  if (tab === 'common-ground') return <CommonGround agreements={view.agreements} id={ids['common-ground']} />;
  if (tab === 'strongest-arguments') return <StrongestArguments camps={view.strongestArguments} id={ids['strongest-arguments']} />;
  if (tab === 'why') return <WhyTab id={ids.why} debateId={debateId} />;
  if (tab === 'cruxes') return <Cruxes cruxes={view.cruxes} id={ids.cruxes} />;
  if (tab === 'open-questions') {
    return (
      <section aria-labelledby={ids['open-questions']}>
        <SectionHead id={ids['open-questions']} sectionKey="open-questions" text="Open questions" intro="Nobody answered these. Expect reviewers to ask." />
        <OpenQuestionsFilter />
        <OpenQuestions groups={view.openQuestionGroups} debateId={debateId} />
      </section>
    );
  }
  return <NextMoves moves={view.nextMoves} id={ids['next-moves']} />;
}

/** The tab bar and its panes. Every pane is rendered (the others `hidden`), so a find match and a pane's own
 *  state (Show more, checked questions) survive a tab change. */
function TabbedSections({ view, ids, debateId, selected, onSelect }: {
  view: SynthesisView; ids: Record<SectionKey, string>; debateId: string; selected: SynthesisTab | null; onSelect: (k: SynthesisTab, focus?: boolean) => void;
}) {
  const baseId = useId();
  const { filter, index } = useContext(DisputeFilterContext);
  const why = useContext(WhyContext);
  const tabs = useMemo(() => tabsOf(view, filter, index, why), [view, filter, index, why]);
  if (tabs.length === 0) return null;
  const current = tabs.some(t => t.key === selected) ? (selected as SynthesisTab) : tabs[0].key;
  return (
    <div className="syn-tabbed">
      <TabBar tabs={tabs} selected={current} baseId={baseId} onSelect={onSelect} />
      {tabs.map(t => (
        <div key={t.key} role="tabpanel" id={`${baseId}-panel-${t.key}`} aria-labelledby={`${baseId}-tab-${t.key}`} className="syn-tabpanel" hidden={t.key !== current}>
          <TabPane tab={t.key} view={view} ids={ids} debateId={debateId} />
        </div>
      ))}
    </div>
  );
}

function ExpandedSections({ view, ids, debateId, selected, onSelect, openDisputes, onToggleDispute, onSetAllDisputes }: {
  view: SynthesisView; ids: Record<SectionKey, string>; debateId: string;
  selected: SynthesisTab | null; onSelect: (k: SynthesisTab, focus?: boolean) => void;
  openDisputes: Set<string>; onToggleDispute: (n: string) => void; onSetAllDisputes: (all: boolean) => void;
}) {
  return (
    <>
      {view.disputes.length > 0 && <ContestedRows disputes={view.disputes} id={ids.disputes} open={openDisputes} onToggle={onToggleDispute} onSetAll={onSetAllDisputes} />}
      <TabbedSections view={view} ids={ids} debateId={debateId} selected={selected} onSelect={onSelect} />
      <footer className="syn-footer">
        <span>Synthesis of the full debate transcript.</span>
      </footer>
    </>
  );
}

export interface SynthesisPanelViewProps {
  view: SynthesisView;
  debateId: string;
  /** The debate's transcript; without it the 'What this drew on' links are hidden (t/1201). */
  transcript?: readonly TranscriptEntry[];
  find?: PanelFind | null;
  /** When omitted the panel has no collapse button (always expanded). */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  /** Moves focus to the first transcript entry; adds the "Skip to transcript" link. */
  onSkip?: () => void;
  /** Opens the New Debate dialog on a question; the "Debate this question" buttons are hidden without it. */
  onDebateTopic?: (topic: string) => void;
  /** t/1635: the out-of-date notice, shown between the heading and the section links. */
  notice?: React.ReactNode;
}

/** t/1154: the panel's own state: the tab shown, the open dispute rows, and the jumps (skip links, D# links, find). */
function useSynthesisPanelState(view: SynthesisView, find: PanelFind | null, rootRef: React.RefObject<HTMLDivElement | null>, why: WhyState) {
  // t/1154: the tab shown (null: the first), and which dispute rows are open (the first, to start).
  const [selectedTab, setSelectedTab] = useState<SynthesisTab | null>(null);
  const [openDisputes, setOpenDisputes] = useState<Set<string>>(() => new Set(isPhone() ? [] : view.disputes.slice(0, 1).map(d => d.n)));
  // A hit in a hidden tab opens its tab. Adjusted while rendering, so the tab is open in the same commit that the
  // page scrolls to the match.
  const findKey = find?.query ? `${find.query}|${find.current}|${why.status}` : null;
  const index = useMemo(() => buildDisputeLinkIndex(view), [view]);
  const [filterN, setFilterN] = useState<string | null>(null);
  // While a find is active nothing is filtered, so every counted match has an element.
  const disputeFilter = useMemo<DisputeFilter>(() => ({
    filter: find?.query ? null : filterN,
    index,
    show: (n, tab) => {
      flushSync(() => { setFilterN(n); setSelectedTab(tab); });
      const h = rootRef.current?.querySelector<HTMLElement>(`[data-syn-heading="${tab}"]`);
      scrollWithin(h, { block: 'start' });
      h?.focus({ preventScroll: true });
    },
    clear: () => setFilterN(null),
  }), [filterN, index, find?.query, rootRef]);
  const [seenFindKey, setSeenFindKey] = useState<string | null>(null);
  if (findKey !== seenFindKey) {
    setSeenFindKey(findKey);
    const tab = find?.query ? synthesisFindTabAt(view, find.query, find.current, why) : null;
    if (tab) setSelectedTab(tab);
  }

  const focusHeading = useCallback((key: SectionKey) => {
    const h = rootRef.current?.querySelector<HTMLElement>(`[data-syn-heading="${key}"]`);
    if (!h) return;
    scrollWithin(h, { block: 'start' });
    h.focus({ preventScroll: true });
  }, []);

  /** Picks a tab; from a skip link it also moves focus to the pane's heading, from the keyboard to the tab. */
  const selectTab = useCallback((key: SynthesisTab, focus?: boolean) => {
    flushSync(() => {
      setSelectedTab(key);
      // The filter belongs to Cruxes and Open questions; the tabs that are never filtered clear it (Design t/1154#7).
      if (key !== 'cruxes' && key !== 'open-questions') setFilterN(null);
    });
    if (focus) rootRef.current?.querySelector<HTMLElement>(`[data-tab="${key}"]`)?.focus();
  }, []);

  const jump = useCallback((key: SectionKey) => {
    if (key !== 'disputes') flushSync(() => setSelectedTab(key));
    focusHeading(key);
  }, [focusHeading]);

  const toggleDispute = useCallback((n: string) => setOpenDisputes(prev => {
    const next = new Set(prev);
    if (next.has(n)) next.delete(n); else next.add(n);
    return next;
  }), []);
  const setAllDisputes = useCallback((all: boolean) => setOpenDisputes(all ? new Set(view.disputes.map(d => d.n)) : new Set()), [view.disputes]);

  const disputeLinks = useMemo<DisputeLinks>(() => ({
    points: new Map(view.disputes.map(d => [d.n, d.point])),
    jump: (n: string) => {
      flushSync(() => setOpenDisputes(prev => new Set(prev).add(n)));
      const h = rootRef.current?.querySelector<HTMLElement>(`[data-dispute-heading="${n}"]`);
      if (!h) return;
      scrollWithin(h, { block: 'start' });
      h.focus({ preventScroll: true });
    },
  }), [view.disputes]);
  return { selectedTab, selectTab, jump, openDisputes, toggleDispute, setAllDisputes, disputeLinks, disputeFilter };
}

/** t/1201: the drawer's state: which statement is open, and the opener that gets focus back on close. */
function useDrewOn(transcript: readonly TranscriptEntry[] | undefined): { api: DrewOnApi | null; drawer: React.ReactNode } {
  const [entryId, setEntryId] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const open = useCallback((id: string, el: HTMLElement) => { opener.current = el; setEntryId(id); }, []);
  const close = useCallback(() => { setEntryId(null); window.requestAnimationFrame(() => opener.current?.focus()); }, []);
  // t/1450 (Design p/409#53, A): a camp chip in the drawer opens the profile dialog. Focus moves to the opener NOW, not on the next
  // frame, because the dialog returns focus to whatever had it when it opened; a deferred focus would also pull focus out of the dialog.
  const closeForProfile = useCallback(() => {
    const el = opener.current;
    if (el?.isConnected) el.focus({ preventScroll: true });
    else getGlobalRecorder()?.record({
      type: 'state.change', component: 'synthesis-sources-drawer', level: 'warn',
      message: "The drawer's opener is no longer on the page; the profile dialog will return focus to the page, not to the link",
    });
    setEntryId(null);
  }, []);
  const refs = entryId ? refsForStatement(transcript, entryId) : null;
  const api = useMemo(() => (transcript ? { transcript, open } : null), [transcript, open]);
  return { api, drawer: refs ? <SynthesisSourcesDrawer key={refs.entryId} refs={refs} onClose={close} onCloseForProfile={closeForProfile} /> : null };
}

export function SynthesisPanelView({ view, debateId, transcript, find = null, collapsed = false, onToggleCollapsed, onSkip, onDebateTopic, notice }: SynthesisPanelViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyId = useId();
  const ids: Record<SectionKey, string> = {
    'common-ground': useId(), disputes: useId(), 'strongest-arguments': useId(), why: useId(), cruxes: useId(), 'open-questions': useId(), 'next-moves': useId(),
  };
  // A find in progress shows everything, so every counted match has an element.
  const isCollapsed = collapsed && !find?.query;
  const why = useWhyGrounding(transcript);
  const { selectedTab, selectTab, jump, openDisputes, toggleDispute, setAllDisputes, disputeLinks, disputeFilter } = useSynthesisPanelState(view, find, rootRef, why);
  const drewOn = useDrewOn(transcript);
  const hasBottomLine = !!(view.bottomLine.paragraph || view.strip || view.bottomLine.settle.length);
  return (
    <FindContext.Provider value={find}>
     <DisputeLinksContext.Provider value={disputeLinks}>
     <DebateTopicContext.Provider value={onDebateTopic ?? null}>
     <DebateIdContext.Provider value={debateId}>
     <DisputeFilterContext.Provider value={disputeFilter}>
     <DrewOnContext.Provider value={drewOn.api}>
     <WhyContext.Provider value={why}>
      <div className="syn-panel" ref={rootRef} data-testid="synthesis-v2" data-collapsed={isCollapsed || undefined}>
        <PanelHeader view={view} ids={ids} collapsed={isCollapsed} bodyId={bodyId} onJump={jump} onSkip={onSkip} onToggle={onToggleCollapsed} notice={notice} />
        <div id={bodyId} className="syn-body">
          {hasBottomLine && !isCollapsed && <BottomLineCard view={view} collapsed={false} />}
          {!isCollapsed && (
            <ExpandedSections view={view} ids={ids} debateId={debateId}
              selected={selectedTab} onSelect={selectTab}
              openDisputes={openDisputes} onToggleDispute={toggleDispute} onSetAllDisputes={setAllDisputes} />
          )}
        </div>
      </div>
      {drewOn.drawer}
     </WhyContext.Provider>
     </DrewOnContext.Provider>
     </DisputeFilterContext.Provider>
     </DebateIdContext.Provider>
     </DebateTopicContext.Provider>
     </DisputeLinksContext.Provider>
    </FindContext.Provider>
  );
}
