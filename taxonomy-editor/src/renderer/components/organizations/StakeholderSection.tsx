// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState, useEffect } from 'react';
import './StakeholderSection.css';
import { api } from '@bridge';
import type { Organization, PovStance, PovAlignmentTier } from '../../bridge/types';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useCampColor } from '../shared/campOptions';
import { isBuiltinTopic } from '@lib/debate/seatInfo';
import { useTopic } from '../../topic/TopicProvider';

const TIER_TO_SCORE: Record<PovAlignmentTier, number> = {
  opposes: -1.0, leans_against: -0.5, mixed_or_silent: 0, leans_toward: 0.5, champions: 1.0,
};
function tierScore(stance: PovStance): number { return TIER_TO_SCORE[stance.tier] ?? 0; }

function PovDots({ alignment }: { alignment?: Organization['pov_alignment'] }) {
  const campColor = useCampColor();
  const isAiTopic = isBuiltinTopic(useTopic()); // t/3349: alignment is recorded against the AI camps only
  if (!alignment || !isAiTopic) return null;
  return (
    <span className="stakeholder-section-pov-dots">
      {(['accelerationist', 'safetyist', 'skeptic'] as const).map((pov) => {
        const stance = alignment[pov];
        if (!stance) return null;
        const score = tierScore(stance);
        const color = campColor(pov) ?? 'var(--text-muted)';
        return (
          <span
            key={pov}
            title={`${pov}: ${stance.tier.replace('_', ' ')}`}
            className="stakeholder-section-pov-dot"
            // eslint-disable-next-line local/no-inline-style -- background/opacity computed from pov + stance score
            style={{ background: color, opacity: Math.max(0.3, Math.abs(score)) }}
          />
        );
      })}
    </span>
  );
}

interface StakeholderSectionProps {
  nodeId: string;
  queryType: 'topic' | 'policy';
}

export function StakeholderSection({ nodeId, queryType }: StakeholderSectionProps) {
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const fetch = queryType === 'topic'
      ? api.getOrganizationsByTopic(nodeId)
      : api.getOrganizationsByPolicy(nodeId);
    void fetch.then((result) => {
      if (!cancelled) { setOrgs(result); setLoading(false); }
    }).catch((err) => {
      getGlobalRecorder()?.record({
        type: 'state.error', component: 'stakeholder-section', level: 'error',
        message: 'Failed to fetch stakeholder organizations',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      if (!cancelled) { setOrgs([]); setLoading(false); }
    });
    return () => { cancelled = true; };
  }, [nodeId, queryType]);

  if (loading || orgs.length === 0) return null;

  return (
    <div className="form-group">
      <label>Stakeholders</label>
      <div className="stakeholder-section-list">
        {orgs.map((org) => (
          <div key={org.id} className="stakeholder-section-item">
            <span className="stakeholder-section-name">{org.name}</span>
            {org.type && (
              <span className="stakeholder-section-type-badge">
                {org.type.replace('_', ' ')}
              </span>
            )}
            <PovDots alignment={org.pov_alignment} />
          </div>
        ))}
      </div>
    </div>
  );
}
