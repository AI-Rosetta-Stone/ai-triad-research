// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { EvidenceContext } from './EvidenceContext';
import { findingOf, storedCheckOf, type FactCheckFindingFields } from './factCheckView';
import { useTermsRows } from './glossary/TermsRowsContext';
import './TranscriptOutline.css';
import { scrollWithin, scrollerOf, targetScrollTop } from '../../utils/scrollWithin';
import { postNavNotice } from '../../navigation/navNotice';
import { useSubCrumbs, type SubCrumb } from '../../navigation/subCrumbs';
import { VIEW_LABEL, DEBATE_VIEWS, type DebateView } from './debateViews';
import type { ReportSection } from './reportSections';
import { warnFallback } from './fallbackWarn';
import { HowOutlineList, howCrumbs, type HowOutlineModel } from './HowOutline';
import { roundCycles } from '@lib/debate/roundCycles';
import { READING_LINE, JUMP_SETTLE_MS, currentOutlineIndex, groupIndexOf, isAtBottom } from './outlineSpy';
import { openSectionAt } from './ReportSection';

/**
 * Minimal structural shape of a transcript entry the outline needs. Kept local
 * so the outline stays decoupled from the store's full entry type (t/2239).
 */
export interface OutlineTranscriptEntry {
  id: string;
  type: string;
  speaker?: string | null;
  /** A fact-check entry carries its check here; the outline's tooltip is the check's one-sentence finding. */
  metadata?: { fact_check?: unknown } | null;
}

type OutlineItem = {
  key: string;
  label: string;
  targetEntryId: string;
  kind: 'section' | 'round' | 'factcheck';
  /** A DOM id to scroll to instead of a transcript entry (the Terms section). */
  targetDomId?: string;
  /** A CSS selector to scroll to (a Report section's heading). */
  targetSelector?: string;
  /** Tooltip; the label when absent. */
  title?: string;
  /** The breadcrumb text when it differs from the label (a count is not part of the crumb). */
  crumb?: string;
};

const DEBATE_TYPES = new Set(['statement', 'cross_respond']);
const NO_TITLES: ReadonlyMap<string, string> = new Map();

/**
 * Derives a phase → round outline from the transcript. Sections mirror the
 * in-transcript phase hairlines (Opening Statements / Cross-Examination /
 * Synthesis). Rounds within the debate section use a speaker-cycle heuristic:
 * a new round begins when a speaker repeats within the current cycle.
 */
function buildOutline(transcript: readonly OutlineTranscriptEntry[], roundTitles: ReadonlyMap<string, string> = NO_TITLES): OutlineItem[] {
  const items: OutlineItem[] = [];
  let section: 'opening' | 'debate' | null = null;
  // The round rule is shared with the round-title step (t/2252): lib/debate/roundCycles.
  const roundStartOf = new Map(roundCycles(transcript).map(r => [r.entryId, r.round]));
  // Fact-checks are collected across the whole pass and emitted as a single
  // grouped section appended at the end (t/2275) — so they stay grouped and
  // sort after Synthesis even when interleaved among debate turns.
  const factChecks: OutlineTranscriptEntry[] = [];

  for (const entry of transcript) {
    const t = entry.type;
    if (t === 'opening') {
      if (section !== 'opening') {
        section = 'opening';
        items.push({ key: `sec-opening-${entry.id}`, label: 'Opening statement', targetEntryId: entry.id, kind: 'section' });
      }
    } else if (DEBATE_TYPES.has(t)) {
      if (section !== 'debate') {
        section = 'debate';
        items.push({ key: `sec-debate-${entry.id}`, label: 'Cross examination', targetEntryId: entry.id, kind: 'section' });
      }
      const roundNum = roundStartOf.get(entry.id);
      if (roundNum !== undefined) {
        const title = roundTitles.get(entry.id);
        // t/2253: a stored title follows the number; the breadcrumb keeps the short form.
        items.push({ key: `round-${roundNum}-${entry.id}`, label: title ? `Round ${roundNum}: ${title}` : `Round ${roundNum}`, targetEntryId: entry.id, kind: 'round', ...(title ? { crumb: `Round ${roundNum}`, title } : {}) });
      }
    } else if (t === 'fact-check') {
      factChecks.push(entry);
    }
    // Other types (probing, clarification, system, question) are not outline
    // anchors; they stay inline in the transcript.
  }

  // Grouped "Fact Check" section appended last, with a numbered sub-item per
  // fact-check anchoring to its entry. Omitted entirely when there are none.
  if (factChecks.length > 0) {
    const first = factChecks[0];
    items.push({ key: `sec-factcheck-${first.id}`, label: 'Fact check', targetEntryId: first.id, kind: 'section' });
    factChecks.forEach((fc, i) => {
      // The tooltip is the check's one-sentence finding (the stored `finding`, else the first sentence of the explanation).
      const finding = findingOf(storedCheckOf(fc.metadata as Record<string, unknown> | undefined) as FactCheckFindingFields | undefined);
      items.push({ key: `factcheck-${i + 1}-${fc.id}`, label: `Fact check ${i + 1}`, targetEntryId: fc.id, kind: 'factcheck', title: finding ?? undefined });
    });
  }

  return items;
}

/** The element an item jumps to, and whose top the scroll-spy measures (t/1700). */
function anchorOf(item: OutlineItem): HTMLElement | null {
  // t/2336: a round that has a body heading is jumped to, and measured, at the heading (the card below it would hide the heading under the top edge).
  if (item.kind === 'round') {
    const heading = document.querySelector<HTMLElement>(`[data-round-heading-for="${item.targetEntryId}"]`);
    if (heading) return heading;
  }
  if (item.targetSelector) return document.querySelector<HTMLElement>(item.targetSelector);
  if (item.targetDomId) return document.getElementById(item.targetDomId);
  return document.getElementById(`debate-entry-${item.targetEntryId}`);
}

/** The transcript scroller (the debate pane), found from the items' anchors; null when none is on the page. */
function transcriptScroller(anchors: readonly (HTMLElement | null)[]): HTMLElement | null {
  const first = anchors.find((a): a is HTMLElement => a instanceof HTMLElement);
  if (!first) return null;
  return (first.closest('.debate-scroll-content') as HTMLElement | null) ?? scrollerOf(first);
}

/**
 * t/1700 (spec docs/ux/debate-outline-scroll-spy.md): the current outline item follows the reader. It listens to scroll events of the transcript
 * scroller only (a capture listener that ignores every other target), measures on the next frame, and pauses while a click jump settles so the
 * highlight does not flicker through the sections in between.
 */
function useOutlineSpy(items: readonly OutlineItem[]): { current: number; jumpTo: (index: number) => void } {
  const [current, setCurrent] = useState(0);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const paused = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  const scheduled = useRef(false);

  const measure = useCallback(() => {
    const anchors = itemsRef.current.map(anchorOf);
    const scroller = transcriptScroller(anchors);
    // Spec §3: a debate that fits without scrolling keeps its first item current.
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 1) { setCurrent(0); return; }
    const box = scroller.getBoundingClientRect();
    const tops = anchors.map(a => (a instanceof HTMLElement ? a.getBoundingClientRect().top - box.top : null));
    const at = currentOutlineIndex(tops, scroller.clientHeight * READING_LINE, isAtBottom(scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight));
    setCurrent(at < 0 ? 0 : at);
  }, []);

  const resume = useCallback(() => {
    clearTimeout(settle.current);
    settle.current = setTimeout(() => { paused.current = false; measure(); }, JUMP_SETTLE_MS);
  }, [measure]);

  useEffect(() => {
    measure();
    // Resolved once per items change, not on every scroll event of every element (Quality p/57#616). Looked up again only while it is missing.
    let scroller = transcriptScroller(items.map(anchorOf));
    const onScroll = (e: Event) => {
      // Re-resolve while missing, and when the pane was replaced with the same items (a remount): the old node is detached (Quality p/57#622).
      if (!scroller || !scroller.isConnected) scroller = transcriptScroller(itemsRef.current.map(anchorOf));
      if (!scroller || e.target !== scroller) return;
      if (paused.current) { resume(); return; }
      if (scheduled.current) return;
      scheduled.current = true; // set before scheduling: the flag must not depend on when the callback runs
      // A frame scheduled before a click jump must not measure during it (it would flash a section the jump passes).
      frame.current = requestAnimationFrame(() => { scheduled.current = false; if (!paused.current) measure(); });
    };
    const onResize = () => { if (!paused.current) measure(); };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onResize);
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
      scheduled.current = false;
    };
  }, [items, measure, resume]);

  useEffect(() => () => clearTimeout(settle.current), []);

  const jumpTo = useCallback((index: number) => {
    paused.current = true;
    setCurrent(index);
    resume();
  }, [resume]);

  return { current, jumpTo };
}

/** Keep the current item visible inside the outline's own scroller; never the page, never focus (spec §3). */
function useFollowInOutline(navRef: React.RefObject<HTMLElement | null>, current: number, shown: boolean): void {
  useEffect(() => {
    const nav = navRef.current;
    if (!shown || !nav || nav.scrollHeight <= nav.clientHeight) return;
    const btn = nav.querySelector<HTMLElement>(`[data-outline-index="${current}"]`);
    if (!btn) return;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const top = targetScrollTop(nav, btn, 'nearest');
    if (top === nav.scrollTop) return;
    if (typeof nav.scrollTo === 'function') nav.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' });
    else nav.scrollTop = top;
  }, [navRef, current, shown]);
}

/**
 * Read-only structural navigator for the transcript (t/2239). Derived entirely
 * from the transcript prop — no new store/server state. Rendered only when the
 * DEBATE_CHAT_REDESIGN flag is on; phase hairlines remain the secondary markers.
 */
/** t/895 (t/844#2): at this width and below the outline is a disclosure above the transcript, closed by default. */
export const OUTLINE_NARROW_QUERY = '(max-width: 767px)';

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(OUTLINE_NARROW_QUERY).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(OUTLINE_NARROW_QUERY);
    const onChange = (e: MediaQueryListEvent) => setNarrow(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return narrow;
}

const REPORT_NOT_READY = 'Not ready yet';

/** What a not-yet-available Report says: the debate is still running, or it closed without a synthesis. */
export interface ReportState { available: boolean; hint?: string }

function ItemList({ items, current, group, onPick }: { items: readonly OutlineItem[]; current: number; group: number; onPick: (index: number, item: OutlineItem) => void }) {
  return (
    <ul className="transcript-outline-list">
      {items.map((item, i) => (
        <li key={item.key} className={`transcript-outline-item transcript-outline-${item.kind}`}>
          <button
            type="button"
            data-outline-index={i}
            className={`transcript-outline-link${i === group ? ' transcript-outline-link--group' : ''}`}
            aria-current={i === current ? 'location' : undefined}
            onClick={() => onPick(i, item)}
            title={item.title ?? item.label}
          >
            {item.label}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** One of the three view rows at desktop width; the active one carries its sections. */
function ViewRow({ view, label, active, disabled, hint, onPick, children }: { view: DebateView; label: string; active: boolean; disabled: boolean; hint?: string; onPick: () => void; children?: React.ReactNode }) {
  return (
    <li className="transcript-outline-viewrow" data-view={view}>
      <button
        type="button"
        className={`transcript-outline-view${active ? ' transcript-outline-view--active' : ''}`}
        aria-current={active ? 'page' : undefined}
        aria-disabled={disabled || undefined}
        onClick={onPick}
      >
        <span className="transcript-outline-caret" aria-hidden="true">{active ? '\u25be' : '\u25b8'}</span>
        {label}
        {disabled && <span className="transcript-outline-hint">{hint ?? REPORT_NOT_READY}</span>}
      </button>
      {active && children}
    </li>
  );
}

/** At 390 the outline is a button naming the view and section; opened, the three views are a segmented control above the active view's sections. */
function NarrowOutline({ view, views, labelOf, currentLabel, open, setOpen, listId, reportAvailable, onPickView, tree, children }: {
  /** t/1812: with this many views the sheet shows the desktop tree (view rows, the active one expanded) instead of the segmented control. */
  tree: React.ReactNode;
  view: DebateView; views: readonly DebateView[]; labelOf: (v: DebateView) => string; currentLabel: string | undefined; open: boolean; setOpen: (o: boolean) => void; listId: string; reportAvailable: boolean; onPickView: (v: DebateView) => void; children: React.ReactNode;
}) {
  return (
    <>
      <button type="button" className="transcript-outline-toggle" aria-expanded={open} aria-controls={listId}
        aria-label={`Outline: ${VIEW_LABEL[view]}${currentLabel ? `, ${currentLabel}` : ''}`} onClick={() => setOpen(!open)}>
        <span className="transcript-outline-toggle-view">{VIEW_LABEL[view]}</span>
        {/* t/1700 §4: the current section after the view, muted and ellipsized; not announced (no live region). */}
        {currentLabel && <span className="transcript-outline-toggle-current"> · {currentLabel}</span>}
      </button>
      {open && (
        <div id={listId} className="transcript-outline-sheet">
          {tree ?? <div className="transcript-outline-segments">
            {views.map(v => (
              <button key={v} type="button" className={`transcript-outline-segment${v === view ? ' transcript-outline-segment--active' : ''}`}
                aria-pressed={v === view} aria-disabled={(v === 'report' && !reportAvailable) || undefined} onClick={() => onPickView(v)}>
                {labelOf(v)}
              </button>
            ))}
          </div>}
          {tree ? null : children}
        </div>
      )}
    </>
  );
}

/** Report, Terms and How (details) are outlines of their own; Brief and Transcript need something to point at (not setup or clarification). */
function hasOutline(view: DebateView, items: readonly OutlineItem[]): boolean {
  return items.length > 0 || view === 'report' || view === 'terms' || view === 'evidence' || view === 'how';
}

/** A press on a view row: a Report that is not written yet says so; the active view scrolls to its top; another view is asked for. */
function pickViewRow(v: DebateView, view: DebateView, reportAvailable: boolean, onSelectView: (v: DebateView) => void): void {
  if (v === 'report' && !reportAvailable) { postNavNotice('The report is written when the debate finishes.'); return; }
  if (v === view) scrollTopOfView(); else onSelectView(v);
}

/** The view rows, the active one expanded to its items (desktop; at 390 from TREE_AT views). */
function ViewTree({ views, view, labelOf, reportState, onPick, children }: { views: readonly DebateView[]; view: DebateView; labelOf: (v: DebateView) => string; reportState: ReportState; onPick: (v: DebateView) => void; children: React.ReactNode }) {
  return (
    <ul className="transcript-outline-views">
      {views.map(v => (
        <ViewRow key={v} view={v} label={labelOf(v)} active={v === view} disabled={v === 'report' && !reportState.available} hint={reportState.hint} onPick={() => onPick(v)}>{children}</ViewRow>
      ))}
    </ul>
  );
}

/** The current item's label, for the 390 button: the How (details) item, else the outline item the reader is at. */
function currentLabelOf(view: DebateView, how: HowOutlineModel | null, items: readonly OutlineItem[], current: number): string | undefined {
  if (view !== 'how') return items[current]?.label;
  return how?.entries.find(e => e.kind === 'item' && e.id === how.current)?.label;
}

/** t/1812 (Design p/14#524): from this many views the 390 sheet is the tree, not the segmented control. */
const TREE_AT = 5;

/** The breadcrumb after the place's own: How (details) has its own item crumb; a view with no items has only the view crumb (Terms) or none. */
function subCrumbsOf(view: DebateView, items: readonly OutlineItem[], current: number, how: HowOutlineModel | null, goTo: (index: number) => void): SubCrumb[] | null {
  if (view === 'how') return how ? howCrumbs(how, VIEW_LABEL.how, scrollTopOfView) : [{ key: 'view-how', text: VIEW_LABEL.how, onSelect: scrollTopOfView }];
  return items.length === 0 && view !== 'terms' && view !== 'evidence' ? null : crumbsFor(view, items, current, scrollTopOfView, goTo);
}

/** t/1809: the view rows; Terms is the last, shown while the debate has terms (rows still being looked up count), with its count in its label. */
function useOutlineViews(view: DebateView): { views: readonly DebateView[]; labelOf: (v: DebateView) => string } {
  const termsState = useTermsRows();
  const termsCount = termsState?.rows.length ?? 0;
  const termsShown = termsCount > 0 || !!termsState?.looking || view === 'terms';
  const { evidence, published, counts } = useContext(EvidenceContext);
  const evidenceCount = evidence.total > 0 ? evidence.total : (counts?.total ?? 0); // t/3306: the server's count until the diagnostics load
  // A published community copy shows Evidence without a count until the reader opens it (t/3169#6).
  const evidenceShown = evidenceCount > 0 || view === 'evidence' || published;
  const views = useMemo(() => DEBATE_VIEWS.filter(v => (v !== 'terms' || termsShown) && (v !== 'evidence' || evidenceShown)), [termsShown, evidenceShown]);
  const labelOf = (v: DebateView): string => countedLabel(v, termsCount, evidenceCount);
  return { views, labelOf };
}

/** A view row's label: Terms and Evidence carry their count (t/3167: the Evidence count is the table's rows). */
function countedLabel(v: DebateView, termsCount: number, evidenceCount: number): string {
  if (v === 'terms' && termsCount > 0) return `Terms (${termsCount})`;
  if (v === 'evidence' && evidenceCount > 0) return `Evidence (${evidenceCount})`;
  return VIEW_LABEL[v];
}

/** The outline items of the view shown: the Report's sections, or the statements' phases, rounds and fact checks. */
function useOutlineItems(transcript: readonly OutlineTranscriptEntry[], view: DebateView, reportSections: readonly ReportSection[] | null, roundTitles: ReadonlyMap<string, string>): OutlineItem[] {
  return useMemo((): OutlineItem[] => {
    if (view === 'report') {
      return (reportSections ?? []).map(sec => ({
        key: `report-${sec.key}`, label: sec.count !== null ? `${sec.label} (${sec.count})` : sec.label, targetEntryId: '',
        targetSelector: `[data-syn-heading="${sec.key}"]`, kind: 'section' as const, crumb: sec.label,
      }));
    }
    // t/1809: the Terms view is one page with no sections of its own (Terms left Brief and Transcript).
    if (view === 'terms' || view === 'evidence' || view === 'how') return [];
    return buildOutline(transcript, roundTitles);
  }, [transcript, view, reportSections, roundTitles]);
}

/**
 * The breadcrumb after the place's own crumbs (docs/ux/debate-three-views.md §7): the view, then the current section's group (the Cross examination of a
 * Round, the Fact check of a Fact check N), then the section. The view crumb is a button to the top of that view; the deepest crumb is the location.
 */
export function crumbsFor(view: DebateView, items: readonly OutlineItem[], current: number, onViewTop: () => void, onGoTo?: (index: number) => void): SubCrumb[] {
  const crumbs: SubCrumb[] = [{ key: `view-${view}`, text: VIEW_LABEL[view], onSelect: onViewTop }];
  const item = items[current];
  if (!item) return crumbs;
  const group = groupIndexOf(items.map(i => i.kind), current);
  // t/1853: every crumb acts, in-page (no history): the group scrolls to its first item, the deepest crumb back to its own start.
  if (group >= 0) crumbs.push({ key: `group-${items[group].key}`, text: items[group].crumb ?? items[group].label, onSelect: onGoTo && (() => onGoTo(group)) });
  crumbs.push({ key: `section-${item.key}`, text: item.crumb ?? item.label, onSelect: onGoTo && (() => onGoTo(current)) });
  return crumbs;
}

export function TranscriptOutline({ transcript, view = 'brief', onSelectView = () => {}, reportSections = null, reportState = { available: false, hint: REPORT_NOT_READY }, announcement = '', how = null, roundTitles = NO_TITLES }: {
  /** t/2253: the stored round titles by the round's first entry id (roundTitleMap); a round without one shows just its number. */
  roundTitles?: ReadonlyMap<string, string>;
  /** t/1812: the How (details) list and its current item. */
  how?: HowOutlineModel | null;
  transcript: readonly OutlineTranscriptEntry[];
  /** The view shown (t/1768); its sections are the outline's items. */
  view?: DebateView;
  onSelectView?: (view: DebateView) => void;
  /** The Report's sections, when it has any (the Report view's items). */
  reportSections?: readonly ReportSection[] | null;
  reportState?: ReportState;
  /** A polite live-region message for a user-initiated switch ('Brief view, 30 statements'). */
  announcement?: string;
}) {
  const items = useOutlineItems(transcript, view, reportSections, roundTitles);
  const { views, labelOf } = useOutlineViews(view);
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const navRef = useRef<HTMLElement>(null);
  const { current, jumpTo } = useOutlineSpy(items);
  const listShown = !narrow || open;
  useFollowInOutline(navRef, current, listShown);
  // The outline position extends the breadcrumb (silently; a click on the view crumb goes to the top of the view, no history entry).
  const goTo = useCallback((i: number) => { const item = items[i]; if (!item) return; jumpTo(i); const anchor = anchorOf(item); openSectionAt(anchor); scrollWithin(anchor, { block: 'start' }); }, [items, jumpTo]);
  // t/1853: the debate title crumb goes to the top of the debate's default view (the Report when one is written, else the Brief): a view switch is a push, as everywhere; when that view is already showing it only scrolls to the top (no history).
  const titleSelect = () => { const home: DebateView = reportState.available ? 'report' : 'brief'; if (view !== home) onSelectView(home); else scrollTopOfView(); };
  useSubCrumbs(useMemo(() => subCrumbsOf(view, items, current, how, goTo), [view, items, current, how, goTo]), { titleSelect });
  // A debate with nothing to point at yet (setup, clarification) has no outline.
  if (!hasOutline(view, items)) return null;

  const pickView = (v: DebateView) => pickViewRow(v, view, reportState.available, onSelectView);
  const itemList = view === 'how' && how ? <HowOutlineList model={how} onPicked={() => { if (narrow) setOpen(false); }} /> : (
    <ItemList items={items} current={current} group={groupIndexOf(items.map(i => i.kind), current)}
      onPick={(i, item) => { jumpTo(i); const anchor = anchorOf(item); openSectionAt(anchor); scrollWithin(anchor, { block: 'start' }); if (narrow) setOpen(false); }} />
  );

  const tree = <ViewTree views={views} view={view} labelOf={labelOf} reportState={reportState} onPick={pickView}>{itemList}</ViewTree>;

  return (
    <nav ref={navRef} className={`transcript-outline${narrow ? ' transcript-outline-narrow' : ''}`} aria-label="Debate outline">
      <span className="sr-only" role="status" aria-live="polite">{announcement}</span>
      {narrow ? (
        <NarrowOutline view={view} views={views} labelOf={labelOf} currentLabel={currentLabelOf(view, how, items, current)} open={open} setOpen={setOpen} listId={listId} reportAvailable={reportState.available} onPickView={pickView} tree={views.length >= TREE_AT ? tree : null}>
          {itemList}
        </NarrowOutline>
      ) : (
        <>
          <div className="transcript-outline-title">Outline</div>
          {tree}
        </>
      )}
    </nav>
  );
}

/** Scroll the page's scroller to the top (the active view's row). */
function scrollTopOfView(): void {
  const scroller = document.querySelector<HTMLElement>('.debate-scroll-content');
  if (!scroller) { warnFallback('TranscriptOutline', 'ScrollerMissing', 'scrollTopOfView: no .debate-scroll-content to scroll'); return; }
  if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: 0 });
  else scroller.scrollTop = 0;
}
