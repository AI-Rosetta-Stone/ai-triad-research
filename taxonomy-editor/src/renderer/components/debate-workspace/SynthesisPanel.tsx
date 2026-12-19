// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/809 (spec docs/ux/debate-synthesis-v2.md §3-§8, §12): the synthesis "sponsor briefing" panel.
// Presentational only: every join, label and rule is in synthesisView.ts, placement and state in
// SynthesisTop.tsx. Share, Export brief, Run another round and Debate this are not rendered:
// nothing in the page can call them (listed in the PR). The panel has no inner scroll box.

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Check } from 'lucide-react';
import { settleSentenceParts, type CampRef, type DisputeCardView, type StripLegendItem, type StripSegment, type StrongestArgumentsCamp, type SynthesisView } from '@lib/debate/synthesisView';
import { type SynthesisTab } from './synthesisFind';
import { buildDisputeLinkIndex, cruxChipText, questionChipText, EMPTY_LINKS, type DisputeLinkIndex } from './synthesisDisputeLinks';
import { CampText } from './campText';
import type { TranscriptEntry } from '@lib/debate/types';
import { refsForStatement } from './synthesisSourceRefs';
import { SynthesisSourcesDrawer } from './SynthesisSourcesDrawer';
import { drewOnLinkText, drewOnLinkLabel } from './synthesisSourcesText';
import { scrollWithin } from '../../utils/scrollWithin';
import { usePreferencesStore } from '../../store/preferencesStore';
import { revealInTranscript } from './revealInTranscript';
import { useKeepTabInView } from './useKeepTabInView';
import { PERSPECTIVE_ORDER, type PerspectiveCamp } from '@lib/electron-shared/perspectiveProfiles';
import { PerspectiveChip } from './PerspectiveCard';
import { DisputeKindLine, SettleRowsContext } from './DisputeSentence';
import { WhyContext, WhyTab } from './WhyTab';
import { useWhyGrounding, type WhyState } from './whyGrounding';
import { strongerLine } from './disputeReasonText';
import { DisputeExtras } from './DisputeExtras';
import { countOccurrences } from './utils';
import { CommonGroundMeta } from './CommonGroundMeta';
import { ResearchPlanBlock } from './ResearchPlanBlock';
import { openQuestionPlansOf, nextMovePlansOf } from './researchPlan';
import { ReportSection, ReportSectionsContext, ExpandAllSections, defaultOpenSections, type ReportSectionKey, type ReportSectionsApi } from './ReportSection';
import { CruxSourcesBlock, CruxSourcesToggle, useCruxSources } from './CruxSources';
import { DisputeEntriesContext, disputeEntryIds } from './disputeEntries';
import type { ResearchBriefResult } from '@lib/debate/researchBrief';
import { commonGroundIntro, warnFewCampsOnce } from './commonGroundPoints';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { FindContext, type PanelFind } from './panelFindContext';
import { rowClickToggles } from './rowToggle';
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

/** The link on a dispute position or Strongest argument; hidden when there is no statement to open (nothing implied), and in the Simple view (t/1806: Advanced only; it
 *  renders nothing, so no gap is left). */
function DrewOnLink({ entryId, camp, statementLabel }: { entryId: string; camp: string; statementLabel?: string }) {
  const api = useContext(DrewOnContext);
  const advanced = usePreferencesStore(st => st.viewMode) === 'advanced';
  const refs = api ? refsForStatement(api.transcript, entryId) : null;
  if (!advanced || !api || !refs) return null;
  return (
    <button type="button" className="syn-link-chip syn-drew-link" aria-haspopup="dialog" aria-label={drewOnLinkLabel(camp, statementLabel)}
      onClick={e => api.open(entryId, e.currentTarget)}>
      {drewOnLinkText(refs.shown.length + refs.more)}
    </button>
  );
}

/** The debate the panel belongs to, so Show in transcript can open a collapsed statement (t/848). */
const DebateIdContext = createContext<string | null>(null);
/** t/2442: the research plan of each crux by its number (C1...); a crux with no plan, or a note instead, has no Research plan button. */
const NO_PLANS: ReadonlyMap<string, ResearchBriefResult> = new Map();
const ResearchPlansContext = createContext<ReadonlyMap<string, ResearchBriefResult>>(NO_PLANS);

/** t/2586 (Design t/2586#2): the research plan of each open question (keyed by its id, Q1...) and of each next move (keyed by its kind);
 *  a question or move with no plan, or a note instead, gets no Research plan button. Both maps are built from the view the panel shows. */
const OpenQuestionPlansContext = createContext<ReadonlyMap<string, ResearchBriefResult>>(NO_PLANS);
const NextMovePlansContext = createContext<ReadonlyMap<string, ResearchBriefResult>>(NO_PLANS);

/** t/2586 (Design t/2586#2 §4; CL owns the final wording): the one purpose line above the notice — what the copied text asks for. */
export const PURPOSE_OPEN_QUESTION = 'A plan to find what is already known about this question and what would answer it.';
export const PURPOSE_NEXT_MOVE = 'A plan to carry out this move: the steps, the evidence it needs, who would act and what it would change.';

function DebateThisQuestion({ text }: { text: string }) {
  const open = useContext(DebateTopicContext);
  if (!open) return null;
  return (
    <button type="button" className="btn btn-ghost btn-xs syn-debate" aria-label={`Debate this question: ${text}`} onClick={() => open(text)}>
      Debate this question
    </button>
  );
}

/** t/1165: the dispute the Cruxes and Open questions sections are filtered to (null: all), and how items link to disputes. */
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

/** A D# as a link, inline in text. */
function DisputeRef({ n }: { n: string }) {
  const ctx = useContext(DisputeLinksContext);
  const tipId = useId();
  const point = ctx?.points.get(n);
  if (!ctx || !point) return <>{n}</>;
  return (
    <span className="syn-ref">
      <a
        href={`#syn-dispute-${n}`}
        className="syn-ref-link"
        aria-describedby={tipId}
        onClick={e => { e.preventDefault(); ctx.jump(n); }}
      >{n}</a>
      <span id={tipId} role="tooltip" className="syn-tip">{point}</span>
    </span>
  );
}

/** Text with D# tokens turned into links ("Settles D1, D2"). */
function WithDisputeRefs({ text }: { text: string }) {
  return <>{text.split(/(D\d+)/).map((part, i) => (/^D\d+$/.test(part) ? <DisputeRef key={i} n={part} /> : part))}</>;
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

/** First `cap` (3) items, then a button. */
function Capped<T>({ items, render, listClass, showAll, showMore, tag = 'ul', onShowFewer, cap = 3 }: {
  items: T[];
  render: (item: T, i: number) => React.ReactNode;
  listClass: string;
  /** Button text when collapsed: "Show all N points" (gets the total). */
  showAll?: (total: number) => string;
  /** Button text when collapsed: "Show N more cruxes" (gets the hidden count). */
  showMore?: (hidden: number) => string;
  tag?: 'ul' | 'ol' | 'div';
  /** How many items show before the button (t/2598: Strongest arguments shows 2 per camp). */
  cap?: number;
  /** Called when "Show fewer" is pressed (a parent may reset its own per-row state). */
  onShowFewer?: () => void;
}) {
  const [picked, setPicked] = useState(false);
  const findOpen = useFindOpen();
  const open = picked || findOpen;
  const listId = useId();
  const hidden = items.length - cap;
  const shown = open || hidden <= 0 ? items : items.slice(0, cap);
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

/** t/1816 (docs/ux/debate-dispute-tiles.md): one card per dispute, a camp-coloured header and the whole question below. No tooltip, no link, no tab stop. */
/** t/1679, t/1806: the verdict chip of a row's header, when the row is not showing the verdict on the winning badge. The type chip and its qualifier are gone: the D line's sentence carries them. */
function DisputeHeaderChips({ d, chipInHeader }: { d: DisputeCardView; chipInHeader: boolean }) {
  const v = d.verdict;
  if (!chipInHeader) return null;
  return (
    <span className="syn-dispute-chips">
      {v.kind === 'camp' && v.camp
        ? <span className={`syn-verdict-chip ${campClass(v.camp.id)}`}>{v.camp.label} stronger</span>
        : <span className="syn-verdict-chip syn-verdict-none">{v.kind === 'none' ? 'No verdict' : 'Unresolved'}</span>}
    </span>
  );
}

/** t/1154: one dispute as a row: id, question, type and verdict chips; opening it shows what Read both sides showed
 *  (the reason, and each camp's position with its Show in transcript link). The open state is the panel's, so a D# link
 *  and Expand all can open rows. */
function DisputeRow({ d, open, onToggle }: { d: DisputeCardView; open: boolean; onToggle: () => void }) {
  const findOpen = useFindOpen();
  const shown = open || findOpen;
  const bodyId = useId();
  const v = d.verdict;
  // t/1679: with the positions visible, the winning position's own pill carries the verdict; otherwise (collapsed row, Unresolved, No verdict, or the camp has no
  // position here) the header chip does.
  const winner = v.kind === 'camp' && v.camp ? d.positions.findIndex(p => p.camp.id === v.camp!.id) : -1;
  const chipInHeader = !(shown && winner >= 0);
  return (
    <article className="syn-dispute" data-dispute={d.n} data-open={shown || undefined}>
      {/* t/1823 (docs/ux/debate-term-marks-everywhere.md §6): the delegated toggle. The question is prose outside the button, so its
          terms are marked; the caret button is the keyboard and screen-reader control; a mouse click anywhere else on the row still
          toggles, except on a term mark, another control, or the end of a text selection. */}
      <h4 id={`syn-dispute-${d.n}`} tabIndex={-1} data-dispute-heading={d.n} className="syn-dispute-q" onClick={(e) => { if (rowClickToggles(e.target, e.currentTarget)) onToggle(); }}>
        <button type="button" className="syn-dispute-toggle" aria-expanded={shown} aria-controls={bodyId} aria-label={`${shown ? 'Collapse' : 'Expand'} ${d.n}`} onClick={onToggle}>
          <span className="syn-dispute-caret" aria-hidden="true">{shown ? '▾' : '▸'}</span>
          <span className="syn-dispute-n">{d.n}</span>
        </button>
        <span className="syn-dispute-text"><Hl k={`${d.n}.point`} text={d.point} /></span>
        <DisputeKindLine n={d.n} />
        <DisputeHeaderChips d={d} chipInHeader={chipInHeader} />
      </h4>
      <div id={bodyId} className="syn-dispute-body" hidden={!shown}>
        {d.positions.length > 0 && (
          <div className="syn-positions">
            {d.positions.map((p, i) => (
              <div key={i} className={`syn-position ${campClass(p.camp.id)}`}>
                {i === winner
                  ? <><span className={`syn-camp-chip syn-stronger-pill ${campClass(p.camp.id)}`}>{p.camp.label} · Stronger</span>{d.why && <p className="syn-stronger-reason"><Hl k={`${d.n}.why`} text={strongerLine(d.why)} /></p>}</>
                  : <CampChip camp={p.camp} />}
                <p><Hl k={`${d.n}.pos${i}`} text={p.stance} /></p>
                {p.sourceEntryId && <TranscriptLink entryId={p.sourceEntryId} text={p.stance} />}
                {p.sourceEntryId && <DrewOnLink entryId={p.sourceEntryId} camp={p.camp.label} statementLabel={p.statementLabel} />}
              </div>
            ))}
          </div>
        )}
        <DisputeTier3 d={d} whyInPill={winner >= 0} />
      </div>
    </article>
  );
}

/** t/2597 (§5): the label of the third tier follows the status pill: `Why it is unresolved`, `Why {camp} made the stronger case`, or `Rationale`. */
export function tier3Label(v: DisputeCardView['verdict']): string {
  if (v.kind === 'camp' && v.camp) return `Why ${v.camp.label} made the stronger case`;
  return v.kind === 'unresolved' ? 'Why it is unresolved' : 'Rationale';
}

/** t/2597: tier 3 of the dispute card: one disclosure under the positions that opens the rationale in place, with the Crux and open-question chips beside it. A card with nothing to
 *  disclose has only the chips. A find opens it, so a counted match is on screen. */
function DisputeTier3({ d, whyInPill }: { d: DisputeCardView; whyInPill: boolean }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const findOpen = useFindOpen();
  const hasMore = !!(d.rationale || d.whatWouldChange || (d.why && !whyInPill) || d.derivedFrom === 'argument_map');
  const shown = open || findOpen;
  return (
    <>
      <div className="syn-dispute-tier3">
        {hasMore && <button type="button" className="syn-tier3-toggle" aria-expanded={shown} aria-controls={bodyId} onClick={() => setOpen(o => !o)}>{tier3Label(d.verdict)}</button>}
        <DisputeLinkChips n={d.n} />
      </div>
      {hasMore && <div id={bodyId} className="syn-tier3-body" hidden={!shown}><DisputeExtras d={d} whyInPill={whyInPill} /></div>}
    </>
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
        <button type="button" className="syn-link-chip" aria-label={`${cruxChipText(cruxes)}: show it in the Cruxes section, filtered to ${n}`} onClick={() => show(n, 'cruxes')}>{cruxChipText(cruxes)}</button>
      )}
      {questions > 0 && (
        <button type="button" className="syn-link-chip" aria-label={`${questionChipText(questions)}: show them in the Open questions section, filtered to ${n}`} title="Linked by the model; some links may be missing or wrong." onClick={() => show(n, 'open-questions')}>{questionChipText(questions)}</button>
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
        <h3 id={id} className="syn-h rs-inner-heading">What is disputed ({disputes.length})</h3>
        <button type="button" className="btn btn-ghost syn-inline" onClick={() => onSetAll(!allOpen)}>{allOpen ? 'Close all disputes' : 'Open all disputes'}</button>
      </div>
      <div className="syn-disputes">{disputes.map(d => <DisputeRow key={d.n} d={d} open={open.has(d.n)} onToggle={() => onToggle(d.n)} />)}</div>
    </section>
  );
}

function OpenQuestionsFilter() {
  const { filter } = useContext(DisputeFilterContext);
  return filter ? <FilterBar n={filter} note="Linked by the model; some links may be missing or wrong." /> : null;
}

/** t/2586 (Design t/2586#2 §1): one open question row: its text, its tags, and (when the question is tied to an empirical dispute, so the builder
 *  offers a plan) the Research plan trigger. The block opens inside the row, full width under it; Esc closes it and returns focus to the trigger.
 *  Rows are independent: opening one does not close another. */
function OpenQuestionRow({ q }: { q: SynthesisView['openQuestions'][number] }) {
  const plan = useContext(OpenQuestionPlansContext).get(q.id);
  const text = plan?.kind === 'brief' ? plan.text : null;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const textId = useId();
  const blockId = `${textId}-block`;
  const close = () => { setOpen(false); triggerRef.current?.focus({ preventScroll: true }); };
  return (
    <li className="syn-question" onKeyDown={e => { if (e.key === 'Escape' && open) close(); }}>
      <span className="syn-question-text" id={textId}><Hl k={q.id} text={q.text} /></span>
      <NoDisputeTag item={q} />
      <DebateThisQuestion text={q.text} />
      {text !== null && (
        <>
          <button type="button" ref={triggerRef} className="btn btn-ghost btn-xs syn-plan" aria-expanded={open} aria-controls={open ? blockId : undefined} aria-describedby={textId} onClick={() => setOpen(o => !o)}>Research plan</button>
          {open && <ResearchPlanBlock id={blockId} text={text} purpose={PURPOSE_OPEN_QUESTION} />}
        </>
      )}
    </li>
  );
}

function OpenQuestions({ groups: allGroups }: { groups: SynthesisView['openQuestionGroups'] }) {
  const { filter, index } = useContext(DisputeFilterContext);
  const groups = filter ? allGroups.map(g => ({ ...g, questions: g.questions.filter(q => index.resolve(q) === filter) })).filter(g => g.questions.length > 0) : allGroups;
  const list = (qs: SynthesisView['openQuestionGroups'][number]['questions']) => (
    <ul className="syn-questions">
      {qs.map(q => <OpenQuestionRow key={q.id} q={q} />)}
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

function SectionHead({ id, sectionKey, text, intro }: { id: string; sectionKey: SectionKey; text: string; intro: string | null }) {
  return (
    <>
      <h3 id={id} data-syn-section-heading={sectionKey} className="syn-h rs-inner-heading">{text}</h3>
      {intro && <p className="syn-intro">{intro}</p>}
    </>
  );
}

/** t/2596 (docs/ux/debate-report-calmer.md §3): text clamped to 3 lines with a button that opens it in place (`Read the full conclusions` / `Show less`); no clamp and no button when it
 *  fits. A find opens it in full, so a counted match is on screen. Used for the conclusions and (Design, t/2596#2) the decisive crux. */
function ClampedText({ className, label, children, deps }: { className: string; label: string; children: React.ReactNode; deps: readonly unknown[] }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const textId = useId();
  const findOpen = useFindOpen();
  const shown = expanded || findOpen;
  useEffect(() => {
    const el = ref.current;
    const measure = () => { if (el && !shown) setOverflows(el.scrollHeight > el.clientHeight + 1); };
    measure();
    // The card can be laid out after mount (a pane that was hidden, a late font): its box changes then, so watch the box as well as the window.
    const watch = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (el) watch?.observe(el);
    window.addEventListener('resize', measure);
    return () => { watch?.disconnect(); window.removeEventListener('resize', measure); };
  }, [shown, ...deps]);
  return (
    <>
      <p id={textId} ref={ref as React.RefObject<HTMLParagraphElement>} className={`${className}${shown ? '' : ' syn-glance-clamped'}`}>{children}</p>
      {(overflows || expanded) && !findOpen && (
        <button type="button" className="syn-glance-more" aria-expanded={expanded} aria-controls={textId} onClick={() => setExpanded(e => !e)}>
          {expanded ? 'Show less' : label}
        </button>
      )}
    </>
  );
}

/** t/2624 (PI): the conclusions are always shown in full, with no clamp and no Read more / Show less (the decisive crux keeps its own clamp, t/2596#2). */
function GlanceText({ view }: { view: SynthesisView }) {
  const bl = view.bottomLine;
  if (!bl.paragraph) return null;
  return (
    <p className="syn-bottom syn-glance-text">
      <Hl k="bl" text={bl.paragraph} />
      {bl.more && <> <Hl k="blmore" text={bl.more} /></>}
    </p>
  );
}

/** The one tally strip: `Stronger case, by dispute:` and the four counts. Each swatch has the written name beside it; the Unresolved swatch is dashed. */
function GlanceTally({ strip }: { strip: NonNullable<SynthesisView['strip']> }) {
  if (strip.pending) return null;
  return (
    <div className="syn-tally">
      <span className="syn-tally-label">Stronger case, by dispute:</span>
      <ul className="syn-legend">
        {strip.legend.map(l => (
          <li key={l.key} className="syn-legend-item">
            <span className={`syn-legend-swatch ${l.key === 'unresolved' || l.key === 'none' ? 'syn-seg-unresolved' : `syn-seg-camp ${campClass(l.key)}`}`} aria-hidden="true" />
            <CampText text={l.label} /> <strong>{l.count}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** t/2596: At a glance replaces Conclusions and the dispute tiles: the text, the decisive crux on one labelled line, the tally. The kind of each dispute is on its card. */
function AtAGlance({ view }: { view: SynthesisView }) {
  const bl = view.bottomLine;
  return (
    <section className="syn-card syn-glance" aria-label="At a glance">
      <h3 className="syn-h" data-syn-heading="conclusions" tabIndex={-1}>At a glance</h3>
      <GlanceText view={view} />
      {bl.decisiveCrux && (
        <div className="syn-glance-crux">
          <span className="syn-glance-label">Decisive crux</span>
          <div className="syn-glance-crux-body"><ClampedText className="syn-glance-crux-text syn-bottom" label="Read the full crux" deps={[bl.decisiveCrux]}><Hl k="crux" text={bl.decisiveCrux} /></ClampedText></div>
        </div>
      )}
      {view.strip && <GlanceTally strip={view.strip} />}
    </section>
  );
}

/** t/2586 (Design t/2586#2 §2): one next-move card, with its Research plan trigger and block. The trigger sits in an action row after the body;
 *  the block opens inside the card. Esc closes it and returns focus to the trigger. Cards are independent. */
function NextMoveCard({ m, i }: { m: SynthesisView['nextMoves'][number]; i: number }) {
  const plan = useContext(NextMovePlansContext).get(m.kind);
  const text = plan?.kind === 'brief' ? plan.text : null;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const blockId = `${titleId}-block`;
  const close = () => { setOpen(false); triggerRef.current?.focus({ preventScroll: true }); };
  return (
    <div className="syn-move" onKeyDown={e => { if (e.key === 'Escape' && open) close(); }}>
      <div className="syn-move-title" id={titleId}><Hl k={`move${i}.title`} text={m.title} /></div>
      <span className="syn-move-chip"><WithDisputeRefs text={m.chip} /></span>
      {m.context && <p className="syn-move-ctx"><Hl k={`move${i}.ctx`} text={m.context} /></p>}
      {m.body && <p><Hl k={`move${i}.body`} text={m.body} /></p>}
      {text !== null && (
        <>
          <div className="syn-move-actions">
            <button type="button" ref={triggerRef} className="btn btn-ghost btn-xs syn-plan" aria-expanded={open} aria-controls={open ? blockId : undefined} aria-describedby={titleId} onClick={() => setOpen(o => !o)}>Research plan</button>
          </div>
          {open && <ResearchPlanBlock id={blockId} text={text} purpose={PURPOSE_NEXT_MOVE} />}
        </>
      )}
    </div>
  );
}

function NextMoves({ moves, id }: { moves: SynthesisView['nextMoves']; id: string }) {
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="syn-h rs-inner-heading">Next moves</h3>
      <div className="syn-moves">
        {moves.map((m, i) => <NextMoveCard key={m.kind} m={m} i={i} />)}
      </div>
    </section>
  );
}

/** t/2526: each point's text (find-highlighted as before) with its camps and flags under it; the intro comes from the same data. */
function CommonGround({ agreements, id }: { agreements: SynthesisView['agreements']; id: string }) {
  const points = agreements.points;
  useEffect(() => { warnFewCampsOnce(points); }, [points]);
  return (
    <section aria-labelledby={id}>
      <SectionHead id={id} sectionKey="common-ground" text="Common ground" intro={commonGroundIntro(points)} />
      {agreements.items.length > 0 ? (
        <Capped
          items={agreements.items}
          listClass="syn-agree"
          showAll={n => `Show all ${n} points`}
          render={(t, i) => (
            <li key={i} className="syn-agree-item">
              <Check size={16} aria-hidden="true" className="syn-check" />
              <div className="syn-agree-body"><Hl k={`ag${i}`} text={t} />{points[i] && <CommonGroundMeta point={points[i]} campClass={campClass} />}</div>
            </li>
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
/** The crux's buttons: Debate this question, and (t/2442) Research plan with its block under the row. Only an empirical crux with a plan has the second. */
type CruxBlock = 'plan' | 'sources' | null;

function CruxActions({ crux, block, onToggleBlock }: { crux: SynthesisView['cruxes'][number]; block: CruxBlock; onToggleBlock: (kind: 'plan' | 'sources') => void }) {
  const planId = useId();
  const sourcesId = useId();
  const plan = useContext(ResearchPlansContext).get(crux.n);
  const { sources, publicAudience } = useCruxSources(crux);
  const text = plan?.kind === 'brief' ? plan.text : null;
  return (
    <>
      <div className="syn-crux-actions">
        <DebateThisQuestion text={crux.question} />
        {text !== null && <button type="button" className="btn btn-ghost btn-xs syn-plan" aria-expanded={block === 'plan'} aria-controls={block === 'plan' ? planId : undefined} onClick={() => onToggleBlock('plan')}>Research plan</button>}
        {sources.length > 0 && <CruxSourcesToggle count={sources.length} open={block === 'sources'} controls={sourcesId} onToggle={() => onToggleBlock('sources')} />}
      </div>
      {text !== null && block === 'plan' && <ResearchPlanBlock id={planId} text={text} />}
      {sources.length > 0 && block === 'sources' && <CruxSourcesBlock id={sourcesId} sources={sources} publicAudience={publicAudience} />}
    </>
  );
}

function CruxCard({ crux, open, onToggle, block, onToggleBlock }: { crux: SynthesisView['cruxes'][number]; open: boolean; onToggle: () => void; block: CruxBlock; onToggleBlock: (kind: 'plan' | 'sources') => void }) {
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
      <CruxActions crux={crux} block={block} onToggleBlock={onToggleBlock} />
    </div>
  );
}

function Cruxes({ cruxes: allCruxes, id }: { cruxes: SynthesisView['cruxes']; id: string }) {
  const { filter, index } = useContext(DisputeFilterContext);
  const cruxes = filter ? allCruxes.filter(c => index.resolve(c) === filter) : allCruxes;
  const [openDetails, setOpenDetails] = useState<Set<string>>(new Set());
  // t/2442, t/2334: at most one block (Research plan, or the cited sources) is open on a crux; opening one closes the other.
  const [openBlocks, setOpenBlocks] = useState<Readonly<Record<string, 'plan' | 'sources'>>>({});
  const toggleBlock = (n: string, kind: 'plan' | 'sources') => setOpenBlocks(prev => {
    const { [n]: current, ...rest } = prev;
    return current === kind ? rest : { ...rest, [n]: kind };
  });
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
        onShowFewer={() => { setOpenDetails(new Set()); setOpenBlocks({}); }}
        render={c => <CruxCard key={c.n} crux={c} open={openDetails.has(c.n)} onToggle={() => toggle(c.n)} block={openBlocks[c.n] ?? null} onToggleBlock={kind => toggleBlock(c.n, kind)} />}
      />
    </section>
  );
}

/** The muted "Show in transcript" link; its aria-label starts with the first words of the text it belongs to. */
function TranscriptLink({ entryId, text }: { entryId: string; text: string }) {
  const debateId = useContext(DebateIdContext);
  return (
    <a href={`#debate-entry-${entryId}`} className="syn-arg-link"
      aria-label={`Show in transcript: ${text.split(/\s+/).slice(0, 6).join(' ')}`}
      onClick={e => { e.preventDefault(); revealInTranscript({ entryId, passage: text, debateId }); }}>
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

/** t/2598 (spec s6): each argument is its text and one meta line (the non-zero relations, Show in transcript, and in Advanced What this drew on); a camp shows its first 2, then Show N more. */
function ArgumentList({ c }: { c: StrongestArgumentsCamp }) {
  return (
    <Capped
      items={c.items} tag="ol" listClass="syn-arg-list" cap={2}
      render={a => {
        const line = argumentLine(a);
        return (
          <li key={a.id} className="syn-arg">
            <p><Hl k={`arg.${c.camp.id}.${a.id}`} text={a.text} /></p>
            <p className="syn-arg-meta">
              {line && <span className="syn-arg-meta-text">{line}</span>}
              <TranscriptLink entryId={a.sourceEntryId} text={a.text} />
              <DrewOnLink entryId={a.sourceEntryId} camp={c.camp.label} />
            </p>
          </li>
        );
      }}
    />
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
  useKeepTabInView(base, selected);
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
        <OpenQuestions groups={view.openQuestionGroups} />
      </section>
    );
  }
  return <NextMoves moves={view.nextMoves} id={ids['next-moves']} />;
}

/** t/1768: the Report's sections, one after another in TAB_ORDER (each omitted when empty). The former tabs are plain sections now. */
/** The teaser of a section row: the first item's own text, cut to one line by CSS. No generated text. */
const firstOf = <T,>(items: readonly T[] | undefined, text: (t: T) => string | undefined): string | null => (items?.length ? (text(items[0]) ?? null) : null);
const TEASER: Record<ReportSectionKey, (v: SynthesisView) => string | null> = {
  disputes: v => firstOf(v.disputes, d => d.point),
  'common-ground': v => firstOf(v.agreements.items, t => t),
  'strongest-arguments': v => firstOf(v.strongestArguments.find(c => c.items.length > 0)?.items, i => i.text),
  why: () => null,
  cruxes: v => firstOf(v.cruxes, c => c.question),
  'open-questions': v => firstOf(v.openQuestions, q => q.text),
  'next-moves': v => firstOf(v.nextMoves, m => m.title),
};
const teaserOf = (view: SynthesisView, k: ReportSectionKey): string | null => TEASER[k](view);

function FlatSections({ view, ids, debateId, tabs }: { view: SynthesisView; ids: Record<SectionKey, string>; debateId: string; tabs: TabInfo[] }) {
  return (
    <>
      {tabs.map(t => (
        <div key={t.key} className="syn-flat-section" data-syn-section={t.key}>
          <ReportSection k={t.key} count={t.count} teaser={teaserOf(view, t.key)}><TabPane tab={t.key} view={view} ids={ids} debateId={debateId} /></ReportSection>
        </div>
      ))}
    </>
  );
}

function ExpandedSections({ view, ids, debateId, openDisputes, onToggleDispute, onSetAllDisputes }: {
  view: SynthesisView; ids: Record<SectionKey, string>; debateId: string;
  openDisputes: Set<string>; onToggleDispute: (n: string) => void; onSetAllDisputes: (all: boolean) => void;
}) {
  const { filter, index } = useContext(DisputeFilterContext);
  const why = useContext(WhyContext);
  const tabs = useMemo(() => tabsOf(view, filter, index, why), [view, filter, index, why]);
  const keys: ReportSectionKey[] = [...(view.disputes.length > 0 ? ['disputes' as const] : []), ...tabs.map(t => t.key)];
  return (
    <>
      <ExpandAllSections keys={keys} />
      <div className="rs-list">
        {view.disputes.length > 0 && (
          <ReportSection k="disputes" count={view.disputes.length} teaser={teaserOf(view, 'disputes')}>
            <ContestedRows disputes={view.disputes} id={ids.disputes} open={openDisputes} onToggle={onToggleDispute} onSetAll={onSetAllDisputes} />
          </ReportSection>
        )}
        <FlatSections view={view} ids={ids} debateId={debateId} tabs={tabs} />
      </div>
    </>
  );
}

export interface SynthesisPanelViewProps {
  view: SynthesisView;
  debateId: string;
  /** The debate's transcript; without it the 'What this drew on' links are hidden (t/1201). */
  transcript?: readonly TranscriptEntry[];
  find?: PanelFind | null;
  /** Opens the New Debate dialog on a question; the "Debate this question" buttons are hidden without it. */
  onDebateTopic?: (topic: string) => void;
  /** t/1635: the out-of-date notice, shown above the Conclusions. */
  notice?: React.ReactNode;
  /** t/2276: the lead image, after the notice and before Conclusions (Design, t/2276#1). */
  lead?: React.ReactNode;
  /** The Why state, when the caller already has it (the outline reads the same one); otherwise the panel reads it. */
  why?: WhyState;
  /** t/2442: the research plan of each crux by its number; absent means no Research plan buttons. */
  plans?: ReadonlyMap<string, ResearchBriefResult>;
}

/** t/1154: the panel's own state: the tab shown, the open dispute rows, and the jumps (skip links, D# links, find). */
function useSynthesisPanelState(view: SynthesisView, find: PanelFind | null, rootRef: React.RefObject<HTMLDivElement | null>) {
  // Which dispute rows are open (the first, to start).
  const [openDisputes, setOpenDisputes] = useState<Set<string>>(() => new Set(view.disputes.length <= 2 ? view.disputes.slice(0, 1).map(d => d.n) : []));
  // t/2595: which Report sections are open (a find opens them all, so every counted match has an element on the page).
  const [openSections, setOpenSections] = useState<Set<ReportSectionKey>>(() => defaultOpenSections());
  const findActive = !!find?.query;
  const sectionsApi = useMemo<ReportSectionsApi>(() => ({
    isOpen: k => findActive || openSections.has(k),
    toggle: k => setOpenSections(prev => { const next = new Set(prev); if (next.has(k)) next.delete(k); else next.add(k); return next; }),
    open: k => setOpenSections(prev => (prev.has(k) ? prev : new Set(prev).add(k))),
  }), [findActive, openSections]);
  const index = useMemo(() => buildDisputeLinkIndex(view), [view]);
  const [filterN, setFilterN] = useState<string | null>(null);
  // While a find is active nothing is filtered, so every counted match has an element.
  const disputeFilter = useMemo<DisputeFilter>(() => ({
    filter: find?.query ? null : filterN,
    index,
    show: (n, tab) => {
      flushSync(() => { setFilterN(n); setOpenSections(prev => new Set(prev).add(tab)); });
      const h = rootRef.current?.querySelector<HTMLElement>(`[data-syn-heading="${tab}"]`);
      scrollWithin(h, { block: 'start' });
      h?.focus({ preventScroll: true });
    },
    clear: () => setFilterN(null),
  }), [filterN, index, find?.query, rootRef]);
  const toggleDispute = useCallback((n: string) => setOpenDisputes(prev => {
    const next = new Set(prev);
    if (next.has(n)) next.delete(n); else next.add(n);
    return next;
  }), []);
  const setAllDisputes = useCallback((all: boolean) => setOpenDisputes(all ? new Set(view.disputes.map(d => d.n)) : new Set()), [view.disputes]);

  const disputeLinks = useMemo<DisputeLinks>(() => ({
    points: new Map(view.disputes.map(d => [d.n, d.point])),
    jump: (n: string) => {
      flushSync(() => { setOpenDisputes(prev => new Set(prev).add(n)); setOpenSections(prev => new Set(prev).add('disputes')); });
      const h = rootRef.current?.querySelector<HTMLElement>(`[data-dispute-heading="${n}"]`);
      if (!h) return;
      scrollWithin(h, { block: 'start' });
      h.focus({ preventScroll: true });
    },
  }), [view.disputes]);
  return { openDisputes, toggleDispute, setAllDisputes, disputeLinks, disputeFilter, sectionsApi };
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

export function SynthesisPanelView({ view, debateId, transcript, find = null, onDebateTopic, notice, lead, why: whyIn, plans }: SynthesisPanelViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const ids: Record<SectionKey, string> = {
    'common-ground': useId(), disputes: useId(), 'strongest-arguments': useId(), why: useId(), cruxes: useId(), 'open-questions': useId(), 'next-moves': useId(),
  };
  const ownWhy = useWhyGrounding(whyIn ? undefined : transcript);
  const why = whyIn ?? ownWhy;
  // t/2586: the plans of the Open questions and Next moves rows, built from the view the panel shows (the builders work from it directly).
  const oqPlans = useMemo(() => openQuestionPlansOf(view), [view]);
  const nmPlans = useMemo(() => nextMovePlansOf(view), [view]);
  const { openDisputes, toggleDispute, setAllDisputes, disputeLinks, disputeFilter, sectionsApi } = useSynthesisPanelState(view, find, rootRef);
  const drewOn = useDrewOn(transcript);
  const disputeEntries = useMemo(() => disputeEntryIds(view.disputes), [view.disputes]);
  const hasBottomLine = !!(view.bottomLine.paragraph || view.strip || view.bottomLine.settle.length);
  return (
    <FindContext.Provider value={find}>
     <DisputeLinksContext.Provider value={disputeLinks}>
     <DebateTopicContext.Provider value={onDebateTopic ?? null}>
     <DebateIdContext.Provider value={debateId}>
     <DisputeFilterContext.Provider value={disputeFilter}>
     <DrewOnContext.Provider value={drewOn.api}>
     <WhyContext.Provider value={why}>
     <DisputeEntriesContext.Provider value={disputeEntries}>
     <ResearchPlansContext.Provider value={plans ?? NO_PLANS}>
     <OpenQuestionPlansContext.Provider value={oqPlans}>
     <NextMovePlansContext.Provider value={nmPlans}>
     <SettleRowsContext.Provider value={view.bottomLine.settleByLayer}>
     <ReportSectionsContext.Provider value={sectionsApi}>
      <div className="syn-panel" ref={rootRef} data-testid="synthesis-v2">
        {notice}
        {lead}
        <div className="syn-body">
          {hasBottomLine && <AtAGlance view={view} />}
          <ExpandedSections view={view} ids={ids} debateId={debateId}
            openDisputes={openDisputes} onToggleDispute={toggleDispute} onSetAllDisputes={setAllDisputes} />
        </div>
      </div>
      {drewOn.drawer}
     </ReportSectionsContext.Provider>
     </SettleRowsContext.Provider>
     </NextMovePlansContext.Provider>
     </OpenQuestionPlansContext.Provider>
     </ResearchPlansContext.Provider>
     </DisputeEntriesContext.Provider>
     </WhyContext.Provider>
     </DrewOnContext.Provider>
     </DisputeFilterContext.Provider>
     </DebateIdContext.Provider>
     </DebateTopicContext.Provider>
     </DisputeLinksContext.Provider>
    </FindContext.Provider>
  );
}
