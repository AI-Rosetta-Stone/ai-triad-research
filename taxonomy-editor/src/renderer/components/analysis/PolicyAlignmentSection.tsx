// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1405 (D-44): Policy Alignment is a section of the Policy Dashboard. The usage map is built once by the
// Dashboard (buildSharedPolicies) and passed down, so the section and the Dashboard read the same policy-action data.

import { useState, useMemo, type Ref } from 'react';
import { useTopic } from '../../topic/TopicProvider';
import { campColorVar } from '../shared/campOptions';
import './PolicyAlignmentSection.css';
import { listedPolicies, policyIdResolver } from '../../utils/policyRegistry';

/** The section's DOM id and its jump-link target. Rosetta Stone's redirect (t/1406) passes this as `section`. */
export const POLICY_ALIGNMENT_SECTION_ID = 'policy-alignment';
export const POLICY_ALIGNMENT_HEADING_ID = 'policy-alignment-heading';

export interface PolicyUsage {
  nodeId: string;
  pov: string;
  framing: string;
}

export interface SharedPolicy {
  id: string;
  action: string;
  povs: string[];
  usages: PolicyUsage[];
}

interface PolicyActionNode {
  id: string;
  graph_attributes?: { policy_actions?: { policy_id?: string; framing: string }[] };
}

export type PovFiles = Record<string, { nodes: PolicyActionNode[] } | null | undefined>;

/** Policies that two or more nodes reference (and that are in the registry), most perspectives first.
 *  `povFiles` maps a POV key (or 'situations') to its taxonomy file. */
export function buildSharedPolicies(
  povFiles: PovFiles,
  registry: { id: string; action: string; status?: string; merged_into?: string }[] | null | undefined,
): SharedPolicy[] {
  const resolve = policyIdResolver(registry);
  const listed = new Map(listedPolicies(registry).map(p => [p.id, p]));
  const namedAs = new Map<string, string>();
  const usageMap = new Map<string, PolicyUsage[]>();
  for (const [pov, file] of Object.entries(povFiles)) {
    if (!file) continue;
    for (const node of file.nodes) {
      for (const pa of node.graph_attributes?.policy_actions || []) {
        if (!pa.policy_id) continue;
        const id = resolve(pa.policy_id);
        const list = usageMap.get(id) || [];
        // A node that named both a policy and its merged copy counts once, under whichever it named first.
        const use = `${pov}/${node.id}/${id}`;
        if ((namedAs.get(use) ?? pa.policy_id) !== pa.policy_id) continue;
        namedAs.set(use, pa.policy_id);
        list.push({ nodeId: node.id, pov, framing: pa.framing });
        usageMap.set(id, list);
      }
    }
  }

  const result: SharedPolicy[] = [];
  for (const [polId, usages] of usageMap) {
    if (usages.length < 2) continue;
    const reg = listed.get(polId);
    if (!reg) continue;
    result.push({ id: polId, action: reg.action, povs: [...new Set(usages.map((u) => u.pov))].sort(), usages });
  }
  return result.sort((a, b) => b.povs.length - a.povs.length || b.usages.length - a.usages.length);
}

/** The camp color and display label for a pov key under the current topic (t/3352): the topic's
 *  camp color var and label; an unknown key stays muted / reads as the raw key, as before. */
function usePovText(): { color: (pov: string) => string; label: (pov: string) => string } {
  const topic = useTopic();
  return {
    color: pov => campColorVar(topic, pov) ?? 'var(--text-muted)',
    label: pov => topic.campByKey(pov)?.label || pov,
  };
}

interface PolicyAlignmentSectionProps {
  policies: SharedPolicy[];
  /** Ref for the heading, so the Dashboard can move focus to it when it scrolls here (tabIndex -1). */
  headingRef?: Ref<HTMLHeadingElement>;
}

type AlignmentFilter = 'cross-pov' | 'all-shared';

export function PolicyAlignmentSection({ policies, headingRef }: PolicyAlignmentSectionProps) {
  const { color: povColor, label: povLabel } = usePovText();
  const [filter, setFilter] = useState<AlignmentFilter>('cross-pov');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const crossPovCount = useMemo(() => policies.filter((p) => p.povs.length > 1).length, [policies]);

  const filtered = useMemo(() => {
    let list = policies;
    if (filter === 'cross-pov') list = list.filter((p) => p.povs.length > 1);
    const q = searchQuery.trim().toLowerCase();
    if (q) list = list.filter((p) => p.id.toLowerCase().includes(q) || p.action.toLowerCase().includes(q));
    return list;
  }, [policies, filter, searchQuery]);

  return (
    <section id={POLICY_ALIGNMENT_SECTION_ID} className="policy-dashboard-section" aria-labelledby={POLICY_ALIGNMENT_HEADING_ID}>
      <h3 id={POLICY_ALIGNMENT_HEADING_ID} ref={headingRef} tabIndex={-1} className="policy-dashboard-section-title">
        Policy Alignment
      </h3>

      {policies.length === 0 ? (
        <div className="policy-dashboard-empty-section">No policy is referenced by more than one taxonomy node yet.</div>
      ) : (
        <>
          <div className="policy-alignment-controls">
            <label className="policy-alignment-field">
              <span className="policy-alignment-label">Show</span>
              <select
                className="policy-alignment-filter"
                value={filter}
                onChange={(e) => setFilter(e.target.value as AlignmentFilter)}
              >
                <option value="cross-pov">Used by 2+ perspectives ({crossPovCount})</option>
                {/* "All shared" counts policies referenced by 2+ nodes, which may all sit in one perspective, not every policy. */}
                <option value="all-shared">Used by 2+ nodes ({policies.length})</option>
              </select>
            </label>
            <label className="policy-alignment-field policy-alignment-field-grow">
              <span className="policy-alignment-label">Filter</span>
              <input
                className="policy-alignment-search"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter policies..."
              />
            </label>
          </div>

          <div className="policy-alignment-count" role="status" aria-live="polite">
            {filtered.length === 0 ? 'No policies match' : `${filtered.length} policies`}
          </div>

          <div className="policy-alignment-list">
            {filtered.map((pol) => {
              const isExpanded = expandedId === pol.id;
              const detailId = `policy-alignment-detail-${pol.id}`;
              return (
                <div key={pol.id} className="policy-alignment-item">
                  <button
                    type="button"
                    className="policy-alignment-item-header"
                    aria-expanded={isExpanded}
                    aria-controls={detailId}
                    onClick={() => setExpandedId(isExpanded ? null : pol.id)}
                  >
                    <span className="policy-alignment-arrow" aria-hidden="true">{isExpanded ? '▼' : '▶'}</span>
                    <span className="policy-alignment-id">{pol.id}</span>
                    <span className="policy-alignment-povs">
                      {pol.povs.map((p) => (
                        <span
                          key={p}
                          className="policy-alignment-pov-dot"
                          /* eslint-disable-next-line local/no-inline-style -- dynamic: data-driven POV color */
                          style={{ background: povColor(p) }}
                          title={povLabel(p)}
                        />
                      ))}
                    </span>
                    <span className="policy-alignment-action">{pol.action}</span>
                    <span className="policy-alignment-usage-count">{pol.usages.length}</span>
                  </button>

                  {isExpanded && (
                    <div id={detailId} className="policy-alignment-detail">
                      <div className="policy-alignment-framings">
                        {pol.usages.map((u, i) => (
                          <div key={i} className="policy-alignment-framing">
                            <div className="policy-alignment-framing-header">
                              <span
                                className="policy-alignment-framing-pov"
                                /* eslint-disable-next-line local/no-inline-style -- dynamic: data-driven POV color */
                                style={{ color: povColor(u.pov) }}
                              >
                                {povLabel(u.pov)}
                              </span>
                              <span className="policy-alignment-framing-node">{u.nodeId}</span>
                            </div>
                            <div className="policy-alignment-framing-text">{u.framing || '(no framing)'}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
