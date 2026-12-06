// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1318: per-statement How tabs, Plan | Claims (N), inside the How pane. They replace the How dropdown
// in the card header. Underline tabs in the synthesis tabs' style, so they read as a sub-view of How and
// not a fourth view mode. Lineage is not a tab (Design p/14#308): it shows at the foot of Plan until
// t/1321 moves it to Why. A card left on the old 'lineage' tier shows both tabs unselected, and the
// reader leaves it by picking one.

import { useRef } from 'react';
import './HowTabs.css';

export type HowTabId = 'reasoning' | 'claims';

const TABS: readonly HowTabId[] = ['reasoning', 'claims'];
const LABELS: Record<HowTabId, string> = { reasoning: 'Plan', claims: 'Claims' };

/** True for the tiers that have a How tab. */
export const isHowTab = (tier: string): tier is HowTabId => (TABS as readonly string[]).includes(tier);

/** The DOM ids that pair a tab with the How panel. */
export const howTabId = (entryId: string, tab: string) => `debate-how-tab-${entryId}-${tab}`;
export const howPanelId = (entryId: string) => `debate-how-panel-${entryId}`;

/** 'Claims (3)', or a bare 'Claims' when there are none (the panel shows the empty text). */
export function howTabLabel(tab: HowTabId, claimCount: number): string {
  return tab === 'claims' && claimCount > 0 ? `Claims (${claimCount})` : LABELS[tab];
}

export function HowTabs({ entryId, activeTier, onSelect, claimCount }: {
  entryId: string;
  /** The card's How tier; one with no tab (a stored 'lineage') selects neither tab. */
  activeTier: string;
  onSelect: (tier: HowTabId) => void;
  claimCount: number;
}) {
  const tabs = TABS;
  // Roving tabindex: the selected tab, or Plan when none is selected, is the one Tab stop.
  const focusable: HowTabId = isHowTab(activeTier) ? activeTier : 'reasoning';
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const handleKey = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (tabs[next] !== activeTier) onSelect(tabs[next]);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="debate-how-tabs" role="tablist" aria-label="How view">
      {tabs.map((id, i) => (
        <button
          key={id}
          ref={el => { tabRefs.current[i] = el; }}
          id={howTabId(entryId, id)}
          type="button"
          role="tab"
          aria-selected={activeTier === id}
          aria-controls={howPanelId(entryId)}
          tabIndex={focusable === id ? 0 : -1}
          className="debate-how-tab"
          onClick={(e) => { e.stopPropagation(); if (activeTier !== id) onSelect(id); }}
          onKeyDown={(e) => handleKey(e, i)}
        >
          {howTabLabel(id, claimCount)}
        </button>
      ))}
    </div>
  );
}
