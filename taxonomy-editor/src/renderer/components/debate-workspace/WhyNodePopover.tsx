// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1308 (Design, p/14#295): the node popup of the Why view. A non-modal popover card anchored to the row that
// opened it on a desktop-width window, a bottom sheet under 700 px. One is open at a time (the parent holds one
// anchor). Esc and a click outside close it; focus moves to the Close button on open and returns to the row on
// close. The content is whyNodeCard.ts's, from the taxonomy store: no fetch, and no shared TaxNodeDetail.

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { OpEdCampTags } from '../opeds/OpEdCampTags';
import { goToPath } from '../../navigation/restore';
import { whyNodeCardModel, type WhyCamp } from './whyNodeCard';
import './WhyNodePopover.css';

const SHEET_BELOW_PX = 700;
const CARD_MAX_WIDTH = 420;
const EDGE = 8;
const GAP = 6;
const FULL_POV = { acc: 'accelerationist', saf: 'safetyist', skp: 'skeptic' } as const;

function useIsSheet(): boolean {
  const [sheet, setSheet] = useState(() => window.innerWidth < SHEET_BELOW_PX);
  useEffect(() => {
    const on = () => setSheet(window.innerWidth < SHEET_BELOW_PX);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return sheet;
}

/** Fixed position beside the anchor: below it, or above when there is not room below; clamped inside the window. */
export function anchoredPosition(anchor: DOMRect, card: { width: number; height: number }, view: { width: number; height: number }): { top: number; left: number } {
  const below = view.height - anchor.bottom - GAP - EDGE;
  const above = anchor.top - GAP - EDGE;
  const top = card.height <= below || below >= above ? anchor.bottom + GAP : Math.max(EDGE, anchor.top - GAP - card.height);
  const left = Math.min(Math.max(EDGE, anchor.left), Math.max(EDGE, view.width - card.width - EDGE));
  return { top: Math.max(EDGE, Math.min(top, view.height - EDGE - Math.min(card.height, view.height - 2 * EDGE))), left };
}

function useCardPosition(anchor: HTMLElement, cardRef: React.RefObject<HTMLDivElement | null>, sheet: boolean): CSSProperties | undefined {
  const [pos, setPos] = useState<CSSProperties | undefined>(undefined);
  useLayoutEffect(() => {
    if (sheet) { setPos(undefined); return undefined; }
    const place = () => {
      const card = cardRef.current;
      if (!card) return;
      const p = anchoredPosition(anchor.getBoundingClientRect(), { width: card.offsetWidth, height: card.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
      setPos({ top: p.top, left: p.left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [anchor, cardRef, sheet]);
  return pos;
}

function CampTag({ camp }: { camp: WhyCamp }) {
  return <OpEdCampTags camps={[FULL_POV[camp]]} />;
}

export function WhyNodePopover({ nodeId, anchor, onClose }: { nodeId: string; anchor: HTMLElement; onClose: () => void }) {
  const titleId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const lookupPinnedData = useTaxonomyStore(s => s.lookupPinnedData);
  const model = whyNodeCardModel(nodeId, lookupPinnedData(nodeId));
  const sheet = useIsSheet();
  const pos = useCardPosition(anchor, cardRef, sheet);

  // Focus into the card on open; back to the row when it goes away (Esc, Close, outside click, another row replacing it).
  useEffect(() => {
    closeRef.current?.focus();
    return () => { if (anchor.isConnected) anchor.focus({ preventScroll: true }); };
  }, [anchor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      // A press on the opening row is that row's own toggle; closing here as well would reopen it.
      if (cardRef.current?.contains(t) || anchor.contains(t)) return;
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown, true);
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('mousedown', onDown, true); };
  }, [anchor, onClose]);

  const openInTaxonomy = () => { if (model.taxonomyPath) { onClose(); goToPath(model.taxonomyPath); } };
  // Not visibility:hidden before it is placed: a hidden element cannot take the focus the effect below gives the Close button.
  const style = sheet ? undefined : { ...pos, maxWidth: CARD_MAX_WIDTH, opacity: pos ? undefined : 0 } as CSSProperties;

  return createPortal(
    // eslint-disable-next-line local/no-inline-style -- the anchored position is computed from the row's rectangle
    <div ref={cardRef} role="dialog" aria-labelledby={titleId} className={`why-node-card${sheet ? ' why-node-card--sheet' : ''}`} style={style} data-testid="why-node-card">
      <div className="why-node-card-head">
        <code className="why-node-card-id">{model.id}</code>
        <button ref={closeRef} type="button" className="why-node-card-close" onClick={onClose}>Close</button>
      </div>
      <h4 id={titleId} className="why-node-card-title">{model.title}</h4>
      {(model.camp || model.category) && (
        <div className="why-node-card-meta">
          {model.camp && <CampTag camp={model.camp} />}
          {model.category && <span className="why-node-card-category">{model.category}</span>}
        </div>
      )}
      {model.missing && <p className="why-node-card-text">No longer in the taxonomy.</p>}
      {model.description && <p className="why-node-card-text">{model.description}</p>}
      {model.taxonomyPath && (
        <button type="button" className="why-node-card-link" onClick={openInTaxonomy}>Open in Taxonomy</button>
      )}
    </div>,
    document.body,
  );
}
