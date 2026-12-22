// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { CSSProperties } from 'react';
import { campColorRef, campTintRef } from '../../topic/campColors';
import './TabBar.css';
import { useTopic } from '../../topic/TopicProvider';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { expectReplace } from '../../navigation';
import type { TabId } from '../../types/taxonomy';
import { CampGlyph, povToCamp } from './CampGlyph';

export function TabBar() {
  const { activeTab, setActiveTab } = useTaxonomyStore();
  const topic = useTopic();
  const TABS = topic.camps.map(c => ({ id: c.key as TabId, label: c.label, prefix: c.prefix })); // the topic's camps, in its order (t/1970 S2b-1)

  // A camp tab is a VIEW of Taxonomy, not a new place (t/4640 spec: "replace on a POV/camp tab
  // switch"). Switching clears the node, then the camp auto-selects its first node
  // (useAutoSelectFirstNode) — both arrivals must replace the current entry, so the switch adds
  // no Back step (Design AC8 round 2: a real camp click went from 6 to 7 entries).
  const switchCamp = (tab: TabId) => {
    expectReplace('taxonomy:none');
    setActiveTab(tab);
  };

  return (
    <div className="tab-bar" role="tablist" aria-label="Perspectives">
      {TABS.map((tab) => (
        <button
          key={tab.id}
          role="tab"
          data-tab={tab.id}
          data-camp-tab
          /* eslint-disable-next-line local/no-inline-style -- dynamic: the camp's own colour tokens, so one rule colours every topic's active tab (t/2757, Design) */
          style={{ '--camp-tab': campColorRef(tab.prefix), '--camp-tab-bg': campTintRef(tab.prefix) } as CSSProperties}
          aria-selected={activeTab === tab.id}
          className={activeTab === tab.id ? 'active' : ''}
          onClick={() => switchCamp(tab.id)}
        >
          {povToCamp(tab.id) && <CampGlyph camp={povToCamp(tab.id)!} size={14} />}
          {tab.label}
        </button>
      ))}
    </div>
  );
}
