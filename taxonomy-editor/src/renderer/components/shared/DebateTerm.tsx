// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1531 (parent t/1524; Design docs/ux/debate-glossary.md §2-3): a term a debate coined, in running text, with its definition popup. It is
// <Term entry={…}> (Term.tsx dispatches here), so the app glossary and the debate glossary share one marker (the dotted underline) and one
// card look (Term.css). The card has two modes: a PREVIEW (hover after 300 ms, or keyboard focus: content only, role="tooltip") and a PINNED
// card (click, tap, Enter or Space: content plus the action row, a non-modal role="dialog" named by the term; Escape returns focus to the term).
// A text entry shows its definition AS TEXT (never HTML or Markdown: Second Opinion condition 6); an entity entry shows an entity card read
// through the bridge's getEntity (tombstones followed server-side). An entity ref that no longer resolves says so; it never throws.

import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { EntityDetail } from '@lib/entities/types';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { DebateGlossaryEntry } from '@lib/debate/debateGlossary';
import { HOVER_DELAY_MS } from './termConstants';
import { EntityMoreInfo, AiDraftNote, PROVENANCE_LABEL, PROVENANCE_TITLE } from './EntityMoreInfo';
import { CloseX } from './CloseX';
import { capitalizeFirst } from '../debate-workspace/glossary/capitalizeFirst';
import { BELOW_CLASS, termScrolledAway, useCardPlacement, type Placement } from './termCardPlacement';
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
  const title = <strong className="debate-term-title">{capitalizeFirst(entry.term)}</strong>;
  if (state.kind === 'loading') return <>{title}<span className="debate-term-meta" role="status">Loading…</span></>;
  if (state.kind === 'error') return <>{title}<span className="debate-term-meta">Couldn’t load this entity. <button type="button" className="debate-term-link" onClick={retry}>Retry</button></span></>;
  if (state.kind === 'not_found') return <>{title}<span className="debate-term-meta">This entity no longer exists.</span></>;
  const e = state.detail.record;
  const prov = e.description_provenance ?? 'human-authored'; // absent = grandfathered as human-authored (lib/entities/types.ts)
  return (
    <>
      <strong className="debate-term-title">{capitalizeFirst(e.name)}</strong>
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
            <strong className="debate-term-title">{capitalizeFirst(entry.term)}</strong>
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
      <CloseX className="debate-term-close" onClose={() => close(true)} />
    </span>
  );
}

/** A press outside the term and its card closes the card (mouse and touch). */
function useOutsideClose(open: boolean, wrapRef: React.RefObject<HTMLElement | null>, tipRef: React.RefObject<HTMLElement | null>, close: () => void): void {
  useEffect(() => {
    if (!open) return;
    // The card is drawn in a portal on document.body, so it is not inside the wrapper: a press in either is inside.
    const onDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (wrapRef.current && !wrapRef.current.contains(target) && !tipRef.current?.contains(target)) close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('touchstart', onDown); };
  }, [open, wrapRef, tipRef]);
}

/** The card's inline style: fixed against its term (left, and bottom or top), the horizontal shift, and its width. */
function cardStyle(place: Placement): React.CSSProperties {
  const vertical: React.CSSProperties = place.below ? { top: place.edge, bottom: 'auto' } : { bottom: place.edge, top: 'auto' };
  const width = place.maxWidth === null ? {} : { '--debate-term-max': `${place.maxWidth}px` };
  return { left: place.left, ...vertical, transform: `translateX(${place.dx}px)`, ...width } as React.CSSProperties;
}

const CARD_CONTROLS = 'button, a[href], input, [tabindex]:not([tabindex="-1"])';

/** Keys on the term: Escape closes (and refocuses); Tab from a pinned term enters its card, which is a portal at the end of the document and would be skipped (spec §7). */
function termKeyDown(e: React.KeyboardEvent, open: boolean, pinned: boolean, close: (refocus?: boolean) => void, tipRef: React.RefObject<HTMLElement | null>): void {
  if (e.key === 'Escape' && open) { e.stopPropagation(); close(true); return; }
  if (e.key !== 'Tab' || e.shiftKey || !pinned) return;
  const first = tipRef.current?.querySelector<HTMLElement>(CARD_CONTROLS);
  if (first) { e.preventDefault(); first.focus({ preventScroll: true }); }
}

/** Keys in the card: Escape closes; Shift+Tab from its first control returns to the term (the card is not next to it in the document). */
function cardKeyDown(e: React.KeyboardEvent, close: (refocus?: boolean) => void, tipRef: React.RefObject<HTMLElement | null>, triggerRef: React.RefObject<HTMLElement | null>): void {
  if (e.key === 'Escape') { e.stopPropagation(); close(true); return; }
  if (e.key === 'Tab' && e.shiftKey && document.activeElement === tipRef.current?.querySelector(CARD_CONTROLS)) { e.preventDefault(); triggerRef.current?.focus({ preventScroll: true }); }
}

export function DebateTerm({ entry, children, isAdmin, onEdit, onOpenEntity, onTurnClick, turnLabel, card }: DebateTermProps) {
  const [mode, setMode] = useState<null | 'preview' | 'pinned'>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const pinnedRef = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipId = useId();
  const open = mode !== null;
  const { state: entity, retry } = useEntity(entry.entity_ref, open && entry.kind === 'entity');

  const clearHover = () => { if (hoverTimer.current !== null) { clearTimeout(hoverTimer.current); hoverTimer.current = null; } };
  useEffect(() => clearHover, []);
  // Refocusing the term after a close would fire onFocus and re-open a preview in the same batch; onFocus consumes this flag instead.
  const suppressPreview = useRef(false);
  const close = (refocus = false) => {
    clearHover(); setMode(null);
    const trigger = triggerRef.current;
    if (!refocus || !trigger) return;
    // A focus() on an already-focused term fires no event, so the flag is set only when focus really moves.
    suppressPreview.current = document.activeElement !== trigger;
    trigger.focus();
    suppressPreview.current = false;
  };

  useOutsideClose(open, wrapRef, tipRef, () => setMode(null));
  // The page scrolling the term out of view closes a preview (spec §7); a pinned card stays.
  const onPageMove = useCallback(() => { if (!pinnedRef.current && termScrolledAway(triggerRef.current)) setMode(null); }, []);
  const place = useCardPlacement(open, triggerRef, tipRef, [mode, entity.kind], onPageMove);

  const pinned = mode === 'pinned';
  pinnedRef.current = pinned;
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
        onFocus={() => { if (!suppressPreview.current) setMode((m) => m ?? 'preview'); }}
        onBlur={(e) => { const to = e.relatedTarget as Node | null; if (!pinned && !wrapRef.current?.contains(to) && !tipRef.current?.contains(to)) setMode(null); }}
        onKeyDown={(e) => termKeyDown(e, open, pinned, close, tipRef)}
      >
        {children ?? entry.term}
      </button>
      {open && createPortal(
        <span ref={tipRef} id={tipId} role={pinned ? 'dialog' : 'tooltip'} aria-label={pinned ? entry.term : undefined}
          className={`glossary-term-tooltip debate-term-tooltip${place.below ? ` ${BELOW_CLASS}` : ''}`}
          // eslint-disable-next-line local/no-inline-style -- the card is fixed against the term: its position, horizontal shift and width are computed from the term and its scroll container
          style={cardStyle(place)}
          onKeyDown={(e) => cardKeyDown(e, close, tipRef, triggerRef)}>
          <span className="glossary-term-card debate-term-card">
            {card ? card.body : <CardBody entry={entry} entity={entity} retry={retry} onTurn={turnClick} label={turnLabel ?? String} />}
            {pinned && <CardActions entry={entry} entity={entity} canEdit={canEdit} onEdit={onEdit} onOpenEntity={onOpenEntity} close={close} extra={card?.actions?.(close)} />}
          </span>
        </span>,
        document.body,
      )}
    </span>
  );
}
