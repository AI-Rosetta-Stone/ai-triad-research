// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState, useMemo } from 'react';
import type { Camp, PublicInquiryShare } from '@lib/inquiry';
import { useTopic } from '../../topic/TopicProvider';

// t/2763: one tab per camp of the topic on screen. A record is keyed by camp prefix (`lib/inquiry`'s schema allows the AI prefixes only, so another
// topic's tabs are empty until it widens). 'situation' is the platform's own tab; no camp prefix can take that name.
type TabId = string;

// The public share's grounding projection strips nodeId (private taxonomy id — see
// lib/inquiry/publicShare.ts PublicNodeRefSchema) — only label + camp survive. This component
// renders those pre-baked labels verbatim; it never resolves anything live against the taxonomy.
type PublicGrounding = PublicInquiryShare['grounding'];

interface PublicGroundingSectionProps {
  grounding: PublicGrounding;
}

export function PublicGroundingSection({ grounding }: PublicGroundingSectionProps) {
  const camps = useTopic().camps;
  const campLabel = (prefix: string): string => camps.find(c => c.prefix === prefix)?.label ?? prefix;
  const [activeTab, setActiveTab] = useState<TabId>(camps[0].prefix);

  const handleTabChange = (tab: TabId) => {
    setActiveTab(tab);
  };

  const getCampLabels = (camp: string) => (grounding.nodesByCamp[camp as Camp] ?? []).map(node => node.label);

  // Falls back to the anchor summary when the child ticket's ranked situationNodes list
  // (t/4592) isn't populated — mirrors GroundingSection's internal-view fallback.
  const getSituationLabels = () => {
    if (grounding.situationNodes && grounding.situationNodes.length > 0) {
      return grounding.situationNodes.slice(0, 3).map(node => node.label);
    }
    return grounding.anchorSummary ? [grounding.anchorSummary] : [];
  };

  const currentLabels = useMemo(() => {
    if (activeTab === 'situation') return getSituationLabels();
    return getCampLabels(activeTab);
  }, [activeTab, grounding]);

  return (
    <section className="pov-inquiry-sect">
      <span className="pov-inquiry-eyebrow">Why</span>

      <div className="pov-grounding-tabs" role="tablist">
        {camps.map(({ prefix: camp }) => (
          <button
            key={camp}
            role="tab"
            aria-selected={activeTab === camp}
            aria-controls={`pov-grounding-panel-${camp}`}
            className={`pov-grounding-tab ${activeTab === camp ? 'active' : ''}`}
            onClick={() => handleTabChange(camp)}
          >
            {campLabel(camp)}
          </button>
        ))}
        <button
          role="tab"
          aria-selected={activeTab === 'situation'}
          aria-controls="pov-grounding-panel-situation"
          className={`pov-grounding-tab ${activeTab === 'situation' ? 'active' : ''}`}
          onClick={() => handleTabChange('situation')}
        >
          Situation
        </button>
      </div>

      <div
        id={`pov-grounding-panel-${activeTab}`}
        role="tabpanel"
        className="pov-grounding-panel"
      >
        {currentLabels.length === 0 ? (
          <div className="pov-grounding-empty">
            {activeTab === 'situation'
              ? 'No situation nodes available'
              : `No grounding nodes for ${campLabel(activeTab)}`}
          </div>
        ) : (
          <div className="pov-grounding-nodes mono">
            {currentLabels.join(' · ')}
          </div>
        )}
      </div>
    </section>
  );
}
