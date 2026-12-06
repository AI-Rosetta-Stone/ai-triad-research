// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Per-statement Why panel tabs: BDI | Vocabulary | Intellectual Lineage (t/1321). Vocabulary is offered only when the statement has
// resolved terms; the Lineage tab is always there, with a count when the statement names lineage, so readers learn it exists.

import { useRef } from 'react';
import './WhyTabs.css';

export type WhyTabId = 'why' | 'terms' | 'lineage';

export function whyTabsFor(hasVocab: boolean, lineageCount: number): { id: WhyTabId; label: string }[] {
  return [
    { id: 'why', label: 'BDI' },
    ...(hasVocab ? [{ id: 'terms' as const, label: 'Vocabulary' }] : []),
    { id: 'lineage', label: lineageCount > 0 ? `Intellectual Lineage (${lineageCount})` : 'Intellectual Lineage' },
  ];
}

export function WhyTabs({ activeTier, onSelect, controlsId, hasVocab, lineageCount }: {
  activeTier: WhyTabId;
  onSelect: (tier: WhyTabId) => void;
  controlsId: string;
  hasVocab: boolean;
  lineageCount: number;
}) {
  const WHY_TABS = whyTabsFor(hasVocab, lineageCount);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const handleKey = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % WHY_TABS.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + WHY_TABS.length) % WHY_TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = WHY_TABS.length - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    onSelect(WHY_TABS[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="debate-why-tabs" role="tablist" aria-label="Why view">
      {WHY_TABS.map(({ id, label }, i) => (
        <button
          key={id}
          ref={el => { tabRefs.current[i] = el; }}
          type="button"
          role="tab"
          aria-selected={activeTier === id}
          aria-controls={controlsId}
          tabIndex={activeTier === id ? 0 : -1}
          className={`debate-why-tab${activeTier === id ? ' debate-why-tab-active' : ''}`}
          onClick={(e) => { e.stopPropagation(); if (activeTier !== id) onSelect(id); }}
          onKeyDown={(e) => handleKey(e, i)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
