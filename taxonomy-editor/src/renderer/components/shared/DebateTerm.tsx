// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1531 (parent t/1524; Design docs/ux/debate-glossary.md §2-3): a term a debate coined, in running text, with its definition popup. It is
// <Term entry={…}> (Term.tsx dispatches here), so the app glossary and the debate glossary share one marker (the dotted underline) and one
// card look (Term.css). The card has two modes: a PREVIEW (hover after 300 ms, or keyboard focus: content only, role="tooltip") and a PINNED
// card (click, tap, Enter or Space: content plus the action row, a non-modal role="dialog" named by the term; Escape returns focus to the term).
// A text entry shows its definition AS TEXT (never HTML or Markdown: Second Opinion condition 6); an entity entry shows an entity card read
// through the bridge's getEntity (tombstones followed server-side). An entity ref that no longer resolves says so; it never throws.

import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { EntityDetail } from '@lib/entities/types';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { DebateGlossaryEntry } from '@lib/debate/debateGlossary';
import { HOVER_DELAY_MS } from './termConstants';
import { EntityMoreInfo, AiDraftNote, PROVENANCE_LABEL, PROVENANCE_TITLE } from './EntityMoreInfo';
import './Term.css';
import './DebateTerm.css';

export interface DebateTermProps {
  entry: DebateGlossaryEntry;
  children?: React.ReactNode;
  /** Shows Edit in the pinned card (the desktop is always admin). */
  isAdmin?: boolean;
  onEdit?: (entry: DebateGlossaryEntry) => void;
  /** 'Open entity' on an entity card; the card closes after. */
  onOpenEntity?: (ref: string) => void;
  /** A turn number in 'From turns …'; the card closes after. Receives the raw stored index, whatever turnLabel shows. */
  onTurnClick?: (turn: number) => void;
  /** The text of a turn button, from the stored 0-based index (readers see the on-screen statement label, e.g. `S${n + 1}`, TL ruling p/11#250). Default: the number. */
  turnLabel?: (turn: number) => string;
  /** t/1605: replaces the card body (title, turns, origin line); `actions` render in the pinned action row, before Close. `entry` stays required: it names the trigger and the dialog. */
  card?: { body: React.ReactNode; actions?: (close: (refocus?: boolean) => void) => React.ReactNode };
}

const TURNS_SHOWN = 6;
const TURNS_SHOWN_WHEN_MORE = 5;

/** `[22, 23, 24, 30]` -> runs `[{start 22, end 24}, {start 30, end 30}]` (sorted, de-duplicated). */
export function collapseTurnRuns(turns: readonly number[]): { start: number; end: number }[] {
  const sorted = [...new Set(turns)].sort((a, b) => a - b);
  const runs: { start: number; end: number }[] = [];
  for (const t of sorted) {
    const last = runs[runs.length - 1];
    if (last && t === last.end + 1) last.end = t; else runs.push({ start: t, end: t });
  }
  return runs;
}

/** The turns shown in the card: all runs up to 6 numbers, else the first 5 and the count of the rest (`+3 more`). */
export function turnsToShow(turns: readonly number[]): { runs: { start: number; end: number }[]; more: number } {
  const unique = [...new Set(turns)].sort((a, b) => a - b);
  if (unique.length <= TURNS_SHOWN) return { runs: collapseTurnRuns(unique), more: 0 };
  return { runs: collapseTurnRuns(unique.slice(0, TURNS_SHOWN_WHEN_MORE)), more: unique.length - TURNS_SHOWN_WHEN_MORE };
}

export function originLine(entry: DebateGlossaryEntry): string {
  if (entry.origin === 'ai') return 'Generated from this debate';
  return entry.drafted_by_ai ? 'Drafted by AI, edited by an admin' : 'Defined by an admin';
}

type EntityState = { kind: 'loading' } | { kind: 'error' } | { kind: 'not_found' } | { kind: 'loaded'; detail: Extract<EntityDetail, { kind: 'entity' }> };

function recordError(message: string, err: unknown): void {
  const e = err as Error;
  getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-term', level: 'warn', message, error: { name: e?.name ?? 'Error', message: String(err), stack: e?.stack } });
}

function useEntity(ref: string | undefined, active: boolean): { state: EntityState; retry: () => void } {
  const [state, setState] = useState<EntityState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active || !ref) return;
    let cancelled = false;
    setState({ kind: 'loading' });
    // Loaded on first use: Term is everywhere in running text, and a static @bridge import here would pull the whole bridge into every file that renders a Term.
    import('@bridge').then(({ api }) => api.getEntity(ref)).then((detail) => {
      if (cancelled) return;
      if (detail.kind === 'entity') setState({ kind: 'loaded', detail });
      else setState({ kind: 'not_found' }); // 'not_found', or a ref of another kind: not an entity this card can show
    }).catch((err) => {
      recordError(`Debate glossary entity ${ref} did not load (the card shows a retry)`, err);
      if (!cancelled) setState({ kind: 'error' });
    });
    return () => { cancelled = true; };
  }, [ref, active, attempt]);
  return { state, retry: () => setAttempt((n) => n + 1) };
}

function Turns({ turns, onTurn, label }: { turns: number[]; onTurn: (turn: number) => void; label: (turn: number) => string }) {
  if (turns.length === 0) return null;
  const { runs, more } = turnsToShow(turns);
  const btn = (n: number) => <button type="button" className="debate-term-turn" onClick={() => onTurn(n)}>{label(n)}</button>;
  return (
    <span className="debate-term-meta">
      From turns{' '}
      {runs.map((r, i) => (
        <Fragment key={r.start}>
          {/* t/1681: a run (S38-S39) and its trailing comma never break apart; the line breaks only between runs */}
          {i > 0 && <>{' '}<wbr /></>}
          <span className="debate-term-run">{btn(r.start)}{r.end > r.start && <>{'-'}{btn(r.end)}</>}{i < runs.length - 1 && ','}</span>
        </Fragment>
      ))}
      {more > 0 && ` +${more} more`}
    </span>
  );
}

function EntityBody({ entry, state, retry }: { entry: DebateGlossaryEntry; state: EntityState; retry: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const title = <strong className="debate-term-title">{entry.term}</strong>;
  if (state.kind === 'loading') return <>{title}<span className="debate-term-meta" role="status">Loading…</span></>;
  if (state.kind === 'error') return <>{title}<span className="debate-term-meta">Couldn’t load this entity. <button type="button" className="debate-term-link" onClick={retry}>Retry</button></span></>;
  if (state.kind === 'not_found') return <>{title}<span className="debate-term-meta">This entity no longer exists.</span></>;
  const e = state.detail.record;
  const prov = e.description_provenance ?? 'human-authored'; // absent = grandfathered as human-authored (lib/entities/types.ts)
  return (
    <>
      <strong className="debate-term-title">{e.name}</strong>
      <span className="debate-term-chips">
        <span className="debate-term-chip">{e.entity_type}</span>
        <span className="debate-term-chip" title={PROVENANCE_TITLE[prov]}>{PROVENANCE_LABEL[prov]}</span>
      </span>
      {state.detail.redirected_from && <span className="debate-term-meta">Merged from {state.detail.redirected_from}</span>}
      <span className={`debate-term-desc${expanded ? '' : ' debate-term-desc--clamped'}`}>{e.description}</span>
      {e.description.length > 220 && (
        <button type="button" className="debate-term-link" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>{expanded ? 'Show less' : 'Show more'}</button>
      )}
      {prov === 'ai-drafted' && <AiDraftNote />}
      <EntityMoreInfo entity={e} />
      {entry.term.trim().toLowerCase() !== e.name.trim().toLowerCase() && <span className="debate-term-meta">Linked from this debate as “{entry.term}”</span>}
    </>
  );
}

function CardBody({ entry, entity, retry, onTurn, label }: { entry: DebateGlossaryEntry; entity: EntityState; retry: () => void; onTurn: (turn: number) => void; label: (turn: number) => string }) {
  return (
    <>
      {entry.kind === 'entity'
        ? <EntityBody entry={entry} state={entity} retry={retry} />
        : (
          <>
            <strong className="debate-term-title">{entry.term}</strong>
            <span className="debate-term-desc">{entry.definition ?? ''}</span>
          </>
        )}
      <Turns turns={entry.source_turns} onTurn={onTurn} label={label} />
      {entry.kind === 'text' && <span className="debate-term-meta">{originLine(entry)}</span>}
    </>
  );
}

function CardActions({ entry, entity, canEdit, onEdit, onOpenEntity, close, extra }: {
  entry: DebateGlossaryEntry; entity: EntityState; canEdit: boolean; onEdit?: (entry: DebateGlossaryEntry) => void;
  onOpenEntity?: (ref: string) => void; close: (refocus?: boolean) => void; extra?: React.ReactNode;
}) {
  return (
    <span className="debate-term-actions">
      {extra}
      {entry.kind === 'entity' && entity.kind === 'loaded' && onOpenEntity && (
        <button type="button" className="debate-term-btn" onClick={() => { close(); onOpenEntity(entry.entity_ref!); }}>Open entity</button>
      )}
      {canEdit && <button type="button" className="debate-term-btn" onClick={() => { close(); onEdit!(entry); }}>Edit</button>}
      <button type="button" className="debate-term-btn debate-term-close" onClick={() => close(true)}>Close</button>
    </span>
  );
}

/** A press outside the term and its card closes the card (mouse and touch). */
function useOutsideClose(open: boolean, wrapRef: React.RefObject<HTMLElement | null>, close: () => void): void {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => { if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('touchstart', onDown); };
  }, [open, wrapRef]);
}

/** Clamp the card into the viewport (8 px margin) and flip it below the term when it would run off the top (as Term). */
/** The card's bounds: its scroll container when it has one (DebateWorkspace's `.debate-scroll-content` clips horizontally and starts right of the rail),
 *  else the window. A card clamped to the window at 390 was still cut by the container (t/1531, Design blocker 1). */
const SCROLL_CONTAINER = '.debate-scroll-content';
const CARD_MAX_WIDTH = 320;
const CARD_MARGIN = 8;
const BELOW_CLASS = 'glossary-term-tooltip--below';

/** t/1724: true when something that is not the card (the sticky debate header or the outline bar) sits over the card's top edge, so the card flips below its term.
 *  Window-top is not enough: at 390 the visible pane starts under those bars. No layout (jsdom), or a point off the window (elementFromPoint answers null): false, and the window-top rule decides. */
function topIsCovered(tip: HTMLElement, r: DOMRect): boolean {
  if (typeof document.elementFromPoint !== 'function') return false;
  const y = r.top + 2;
  const x = Math.min(Math.max(r.left + CARD_MARGIN, 0), window.innerWidth - 1);
  const el = document.elementFromPoint(x, y);
  return el !== null && !tip.contains(el);
}

interface Placement { dx: number; below: boolean; maxWidth: number | null }
const NO_PLACEMENT: Placement = { dx: 0, below: false, maxWidth: null };

/** The part of the scroll container a card can occupy: inside its border and without the scrollbar gutter (clientWidth), so the 8 px margin is
 *  kept from the VISIBLE edge (t/1695, DebateWorkspace's 390 measurement: rect right 382, visible right 374). No layout (jsdom) falls back to the rect. */
function visibleBox(el: Element | null | undefined): { left: number; right: number; width: number } {
  if (!el) return { left: 0, right: window.innerWidth, width: window.innerWidth };
  const r = el.getBoundingClientRect();
  const left = r.left + (el.clientLeft || 0);
  const width = el.clientWidth || r.width;
  return { left, right: left + width, width };
}

function useCardPlacement(open: boolean, tipRef: React.RefObject<HTMLElement | null>, deps: unknown[]): Placement {
  const [place, setPlace] = useState<Placement>(NO_PLACEMENT);
  useLayoutEffect(() => {
    if (!open) { setPlace(NO_PLACEMENT); return; }
    const tip = tipRef.current;
    if (!tip) return;
    // t/1724: measure where the card sits ABOVE the term, whichever side it is on now (React owns the class, so it is put back before paint).
    const hadBelow = tip.classList.contains(BELOW_CLASS);
    tip.classList.remove(BELOW_CLASS);
    // The tip stays mounted from a hover preview to a pin, so it still carries the shift computed last time: measure it unshifted, or the shift resets to 0 and the card pokes past the edge again.
    const shifted = tip.style.transform;
    tip.style.transform = 'none';
    const r = tip.getBoundingClientRect();
    const covered = topIsCovered(tip, r);
    tip.style.transform = shifted;
    if (hadBelow) tip.classList.add(BELOW_CLASS);
    const box = visibleBox(tip.closest(SCROLL_CONTAINER));
    // The card is min(320, container width - 16) wide (the CSS reads --debate-term-max); measured against that width, not the one before it applies.
    const width = Math.min(CARD_MAX_WIDTH, box.width - 2 * CARD_MARGIN);
    let dx = 0;
    if (r.left + width > box.right - CARD_MARGIN) dx = box.right - CARD_MARGIN - (r.left + width);
    if (r.left + dx < box.left + CARD_MARGIN) dx = box.left + CARD_MARGIN - r.left;
    setPlace({ dx, below: r.top < CARD_MARGIN || covered, maxWidth: width });
  }, [open, tipRef, ...deps]);
  return place;
}

export function DebateTerm({ entry, children, isAdmin, onEdit, onOpenEntity, onTurnClick, turnLabel, card }: DebateTermProps) {
  const [mode, setMode] = useState<null | 'preview' | 'pinned'>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipId = useId();
  const open = mode !== null;
  const { state: entity, retry } = useEntity(entry.entity_ref, open && entry.kind === 'entity');

  const clearHover = () => { if (hoverTimer.current !== null) { clearTimeout(hoverTimer.current); hoverTimer.current = null; } };
  useEffect(() => clearHover, []);
  const close = (refocus = false) => { clearHover(); setMode(null); if (refocus) triggerRef.current?.focus(); };

  useOutsideClose(open, wrapRef, () => setMode(null));
  const place = useCardPlacement(open, tipRef, [mode, entity.kind]);

  const pinned = mode === 'pinned';
  const turnClick = (n: number) => { close(); onTurnClick?.(n); };
  const canEdit = !!isAdmin && !!onEdit;

  return (
    <span className="glossary-term debate-term" ref={wrapRef}
      onPointerEnter={(e) => { if (e.pointerType === 'touch' || pinned) return; clearHover(); hoverTimer.current = setTimeout(() => setMode((m) => m ?? 'preview'), HOVER_DELAY_MS); }}
      onPointerLeave={(e) => { if (e.pointerType === 'touch') return; clearHover(); if (!pinned) setMode(null); }}>
      <button
        ref={triggerRef}
        type="button"
        className="glossary-term-trigger"
        aria-describedby={mode === 'preview' ? tipId : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setMode((m) => (m === 'pinned' ? null : 'pinned'))}
        onFocus={() => setMode((m) => m ?? 'preview')}
        onBlur={(e) => { if (!pinned && !wrapRef.current?.contains(e.relatedTarget as Node | null)) setMode(null); }}
        onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); close(true); } }}
      >
        {children ?? entry.term}
      </button>
      {open && (
        <span ref={tipRef} id={tipId} role={pinned ? 'dialog' : 'tooltip'} aria-label={pinned ? entry.term : undefined}
          className={`glossary-term-tooltip debate-term-tooltip${place.below ? ` ${BELOW_CLASS}` : ''}`}
          // eslint-disable-next-line local/no-inline-style -- the horizontal shift and the card width are computed from its scroll container
          style={{ transform: `translateX(${place.dx}px)`, ...(place.maxWidth === null ? {} : { '--debate-term-max': `${place.maxWidth}px` } as React.CSSProperties) }}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(true); } }}>
          <span className="glossary-term-card debate-term-card">
            {card ? card.body : <CardBody entry={entry} entity={entity} retry={retry} onTurn={turnClick} label={turnLabel ?? String} />}
            {pinned && <CardActions entry={entry} entity={entity} canEdit={canEdit} onEdit={onEdit} onOpenEntity={onOpenEntity} close={close} extra={card?.actions?.(close)} />}
          </span>
        </span>
      )}
    </span>
  );
}
