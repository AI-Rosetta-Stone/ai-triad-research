// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3169 (Design t/3168#2): the pieces the Evidence page and a statement's evidence list share: the quality chip, the type word and the source button
// that opens a document card (a pop-over from 640 px, inline below it).

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTopicSeats } from '../../topic/seats';
import type { EvidenceItem } from './evidenceOfDebate';
import { TYPE_WORDS, positionWording, qualityWording } from './evidenceTableModel';
import { SourceDocCard } from './StatementSourcesLine';
import './EvidenceParts.css';

const WIDE = '(min-width: 640px)';

export function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(WIDE);
    if (!mq) return undefined;
    const on = (): void => setWide(mq.matches);
    mq.addEventListener('change', on);
    on();
    return () => mq.removeEventListener('change', on);
  }, []);
  return wide;
}

/** The chip wording of an item, using the topic's camp labels. */
export function useQualityOf(): (item: EvidenceItem) => string {
  const seats = useTopicSeats();
  return useMemo(() => {
    const label = (pov: string): string => seats.find(s => s.key === pov)?.label ?? pov;
    return (item: EvidenceItem) => qualityWording(item, label);
  }, [seats]);
}

export function QualityCell({ item }: { item: EvidenceItem }) {
  const qualityOf = useQualityOf();
  const position = item.kind === 'fact' ? positionWording(item.docPosition) : null;
  return (
    <>
      <span className="evidence-chip">{qualityOf(item)}</span>
      {position && <span className="evidence-position">{position}</span>}
    </>
  );
}

export const typeWord = (item: EvidenceItem): string => TYPE_WORDS[item.kind];

const NOT_RECORDED = 'title not recorded';

function popoverStyle(anchor: HTMLElement | null): CSSProperties {
  if (!anchor) return {};
  const r = anchor.getBoundingClientRect();
  const width = Math.min(480, window.innerWidth - 16);
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
  const below = r.bottom + 6;
  const fitsBelow = below + 220 < window.innerHeight;
  return fitsBelow ? { top: below, left, width } : { bottom: window.innerHeight - r.top + 6, left, width };
}

/** The document button of an item and its card. `onOpenChange` lets a table keep one card open at a time. */
export function SourceButton({ item, open, onToggle }: { item: EvidenceItem; open: boolean; onToggle: (open: boolean) => void }) {
  const doc = item.doc;
  const wide = useWide();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const cardId = useId();
  const [style, setStyle] = useState<CSSProperties>({});
  useLayoutEffect(() => { if (open && wide) setStyle(popoverStyle(btn.current)); }, [open, wide]);
  useEffect(() => {
    if (!open || !wide) return undefined;
    const close = (): void => { onToggle(false); btn.current?.focus({ preventScroll: true }); };
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) onToggle(false);
    };
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, wide, onToggle]);
  if (!doc) return <span className="evidence-no-source">No source named</span>;
  const closeNarrow = (e: ReactKeyboardEvent): void => {
    if (e.key !== 'Escape' || !open || wide) return;
    e.stopPropagation();
    onToggle(false);
    btn.current?.focus({ preventScroll: true });
  };
  return (
    <span className="evidence-source" onKeyDown={closeNarrow}>
      <button ref={btn} type="button" className="evidence-source-btn" aria-expanded={open} aria-controls={open ? cardId : undefined} onClick={() => onToggle(!open)}>{doc.title}</button>
      {doc.idLike && <span className="evidence-source-note">{NOT_RECORDED}</span>}
      {open && wide && (
        // eslint-disable-next-line local/no-inline-style -- the pop-over sits at the button's measured position, which no class can express
        <div ref={pop} className="evidence-popover" role="dialog" aria-label={doc.title} id={cardId} style={style}>
          <SourceDocCard doc={doc} id={`${cardId}-card`} />
          <button type="button" className="sources-doc-btn" onClick={() => { onToggle(false); btn.current?.focus({ preventScroll: true }); }}>Close</button>
        </div>
      )}
      {open && !wide && <SourceDocCard doc={doc} id={cardId} />}
    </span>
  );
}
