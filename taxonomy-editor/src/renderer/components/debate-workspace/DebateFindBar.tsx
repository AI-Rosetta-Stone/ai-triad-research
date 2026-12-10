// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1322: the inline find bar at the top of the debate pane (moved out of DebateWorkspace.tsx).
// One row: a labelled input, the count ('3 of 12' / 'No matches'), Previous / Next and Close.
// Not a modal. A polite live region announces the count when it changes.

import { useEffect, useId, useRef } from 'react';
import { findAnnouncement, findCountText, findElsewhereText, type FindElsewhere } from './useDebateFind';
import { VIEW_LABEL, type DebateView } from './debateViews';
import './DebateFindBar.css';

export function DebateFindBar({ input, query, onInputChange, current, total, onPrev, onNext, onClose, searchingTextView, view, elsewhere, onShowElsewhere }: {
  /** What the reader typed. */
  input: string;
  /** The effective (debounced, >= 2 characters) query the count is for. */
  query: string;
  onInputChange: (q: string) => void;
  current: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  /** True while the debate's View is Why or How: the search reads the statement text. */
  searchingTextView: boolean;
  /** t/1768: the view searched (find searches the view shown only), the view that has matches when this one has none, and the button that switches to it. */
  view?: DebateView;
  elsewhere?: FindElsewhere | null;
  onShowElsewhere?: (view: DebateView) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const labelId = useId();
  const helperId = useId();
  useEffect(() => { inputRef.current?.focus(); }, []);
  const paneLabel = view ? VIEW_LABEL[view] : undefined;
  const count = findCountText(query, current, total, paneLabel);
  const noMatchLine = query && total === 0 && paneLabel ? findElsewhereText(paneLabel, elsewhere ?? null) : null;

  return (
    <div className="debate-find-bar" role="search" aria-labelledby={labelId}>
      <label id={labelId} className="debate-find-sr-only" htmlFor={`${labelId}-input`}>Find in debate</label>
      <input
        ref={inputRef}
        id={`${labelId}-input`}
        className="debate-find-input"
        type="search"
        placeholder="Find in debate…"
        autoComplete="off"
        spellCheck={false}
        aria-describedby={searchingTextView ? helperId : undefined}
        value={input}
        onChange={(e) => onInputChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          else if (e.key === 'Enter') { e.preventDefault(); if (e.shiftKey) onPrev(); else onNext(); }
        }}
      />
      {searchingTextView && <span id={helperId} className="debate-find-helper">Searching the Text view</span>}
      <span className="debate-find-count" aria-hidden={noMatchLine ? undefined : true}>{noMatchLine ?? count}</span>
      {noMatchLine && elsewhere && onShowElsewhere && (
        <button type="button" className="debate-find-elsewhere" onClick={() => onShowElsewhere(elsewhere.view)}>Show in {VIEW_LABEL[elsewhere.view]}</button>
      )}
      <span className="debate-find-sr-only" role="status" aria-live="polite">{findAnnouncement(query, current, total)}</span>
      <button type="button" className="debate-find-nav" onClick={onPrev} disabled={total === 0} aria-label="Previous match" title="Previous match (Shift+Enter)">
        <span aria-hidden="true">▲</span>
      </button>
      <button type="button" className="debate-find-nav" onClick={onNext} disabled={total === 0} aria-label="Next match" title="Next match (Enter)">
        <span aria-hidden="true">▼</span>
      </button>
      <button type="button" className="debate-find-close" onClick={onClose} aria-label="Close" title="Close (Esc)">
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}
