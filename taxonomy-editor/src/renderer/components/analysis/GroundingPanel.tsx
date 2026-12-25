// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState, useMemo, useEffect, useRef } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTopic } from '../../topic/TopicProvider';
import { isBuiltinTopic, seatLabelFor } from '@lib/debate/seatInfo';
import type { TopicContext } from '@lib/topic/browser';
import type { DebateSession } from '../../types/debate';
import type { DebateTestedTier } from '../../bridge/types';
import './GroundingPanel.css';

/** A speaker's label: the topic's seat label (t/3352); non-seat speakers keep their fixed labels. */
function useSpeakerLabel(): (speaker: string) => string {
  const topic = useTopic();
  return speaker => {
    if (speaker === 'system') return 'Moderator';
    if (speaker === 'user') return 'You';
    if (speaker === 'document') return 'Document';
    if (speaker === 'moderator') return 'Moderator';
    return seatLabelFor(topic, speaker);
  };
}

type RefDetail = { entryId: string; stmtId: string; speaker: string; relevance: string };

type TestingLevel = 'contested' | 'well-tested' | 'cited';

type TestingInfo = { level: TestingLevel; reason: string };

const TESTING_BADGE_LABEL: Record<TestingLevel, string> = {
  contested: 'Contested',
  'well-tested': 'Well-tested',
  cited: 'Cited',
};

const TESTING_REASON = 'Historical testing level from BDI taxonomy';

// Short, definitional POV-camp descriptions keyed by node-id prefix. Mirrors the
// hand-written desc map in debate-diagnostics/window/shared/INodeRow.tsx's SpeakerCell
// (same tone/wording) — duplicated locally rather than factored into a shared module since
// it's a 3-entry constant owned by a different role (e/259). Situation nodes (`sit-*`) are
// cross-cutting, not owned by one camp, so they intentionally have no entry here.
const POV_CAMP_DESC: Record<string, string> = {
  acc: 'Accelerationist — advocates rapid AI development',
  saf: 'Safetyist — prioritizes AI safety and alignment',
  skp: 'Skeptic — questions assumptions from all sides',
};

// Derive the POV camp description from a taxonomy node id's camp prefix (t/3352: the topic's
// own camps — the built-in AI topic reads the description table, another topic reads its camp label).
// Returns undefined for node ids with no camp owner (e.g. sit-* cross-cutting situations).
function povCampDescFromNodeId(topic: TopicContext, nodeId: string): string | undefined {
  const camp = topic.camps.find(c => nodeId.startsWith(`${c.prefix}-`));
  if (!camp) return undefined;
  return isBuiltinTopic(topic) ? POV_CAMP_DESC[camp.prefix] : camp.label;
}

// Historical debate_tested.tier from the BDI taxonomy → display TestingLevel.
// 'untested' has no badge — a node with no historical testing data shouldn't carry a testing claim.
function testingLevelFromTier(tier: DebateTestedTier | undefined): TestingInfo | undefined {
  if (tier === 'well_tested') return { level: 'well-tested', reason: TESTING_REASON };
  if (tier === 'contested') return { level: 'contested', reason: TESTING_REASON };
  if (tier === 'cited') return { level: 'cited', reason: TESTING_REASON };
  return undefined;
}

type LineageEffectiveness = {
  boosted: number;
  promoted: number;
  promotedReferenced: number;
  promotedRefRate: number;
  baselineRefRate: number;
};

type LineageManifest = {
  lineage_boost?: { boostedNodeIds?: string[]; promotedNodeIds?: string[] };
  povNodeIds?: string[];
};

type LineageSets = {
  boosted: Set<string>;
  promoted: Set<string>;
  injected: Set<string>;
  referenced: Set<string>;
};

// Fold one transcript entry's injection manifest into the accumulating lineage sets.
function accumulateLineageEntry(entry: DebateSession['transcript'][number], sets: LineageSets): void {
  if (entry.type !== 'opening' && entry.type !== 'statement') return;
  const manifest = (entry.metadata as Record<string, unknown>)?.injection_manifest as LineageManifest | undefined;
  if (!manifest) return;

  for (const id of (entry.taxonomy_refs ?? []).map((r: { node_id: string }) => r.node_id)) sets.referenced.add(id);
  for (const id of manifest.povNodeIds ?? []) sets.injected.add(id);

  const lb = manifest.lineage_boost;
  if (lb) {
    for (const id of lb.boostedNodeIds ?? []) sets.boosted.add(id);
    for (const id of lb.promotedNodeIds ?? []) sets.promoted.add(id);
  }
}

// Compute lineage effectiveness from injection manifests (same logic as calibrationLogger)
function computeLineageEffectiveness(transcript: DebateSession['transcript']): LineageEffectiveness | null {
  const sets: LineageSets = {
    boosted: new Set<string>(),
    promoted: new Set<string>(),
    injected: new Set<string>(),
    referenced: new Set<string>(),
  };

  for (const entry of transcript) accumulateLineageEntry(entry, sets);

  if (sets.boosted.size === 0) return null;

  const promotedReferenced = [...sets.promoted].filter(id => sets.referenced.has(id)).length;
  const promotedRefRate = sets.promoted.size > 0 ? promotedReferenced / sets.promoted.size : 0;
  const baselineRefRate = sets.injected.size > 0 ? sets.referenced.size / sets.injected.size : 0;

  return {
    boosted: sets.boosted.size,
    promoted: sets.promoted.size,
    promotedReferenced,
    promotedRefRate,
    baselineRefRate,
  };
}

type WellTestedExclusion = {
  /** Cited POV (BDI) nodes, and how many of them currently carry the well_tested tier. */
  citedBdi: number;
  citedWellTested: number;
  /** Largest per-turn pre-filter counts from the manifests' `testing_selection` (null for pre-feature debates). */
  maxWellTestedExcluded: number | null;
  maxGreatestHitsExcluded: number | null;
  underTestedPromoted: number;
};

type TestingSelectionManifest = {
  testing_selection?: { well_tested_excluded?: number; greatest_hits_excluded?: number; under_tested_promoted_ids?: string[] };
};

// Summarize the exclude-well-tested mode (null when the debate ran without it): what the selection
// pre-filtered (from injection manifests) and whether the cited grounding moved off well-tested nodes.
// t/3352: the cited-BDI count filters by the topic's camp prefixes (was the AI table's acc/saf/skp).
function computeWellTestedExclusion(
  debate: DebateSession,
  citedIds: string[],
  nodeTestedMap: Map<string, DebateTestedTier>,
  topic: TopicContext,
): WellTestedExclusion | null {
  if (!debate.exclude_greatest_hits) return null;
  let maxWellTestedExcluded: number | null = null;
  let maxGreatestHitsExcluded: number | null = null;
  const promoted = new Set<string>();
  for (const entry of debate.transcript) {
    const ts = ((entry.metadata as Record<string, unknown>)?.injection_manifest as TestingSelectionManifest | undefined)?.testing_selection;
    if (!ts) continue;
    maxWellTestedExcluded = Math.max(maxWellTestedExcluded ?? 0, ts.well_tested_excluded ?? 0);
    maxGreatestHitsExcluded = Math.max(maxGreatestHitsExcluded ?? 0, ts.greatest_hits_excluded ?? 0);
    for (const id of ts.under_tested_promoted_ids ?? []) promoted.add(id);
  }
  const bdi = citedIds.filter(id => topic.camps.some(c => id.startsWith(`${c.prefix}-`)));
  return {
    citedBdi: bdi.length,
    citedWellTested: bdi.filter(id => nodeTestedMap.get(id) === 'well_tested').length,
    maxWellTestedExcluded,
    maxGreatestHitsExcluded,
    underTestedPromoted: promoted.size,
  };
}

function WellTestedExclusionBox({ summary }: { summary: WellTestedExclusion | null }) {
  if (!summary) return null;
  const promoted = summary.underTestedPromoted;
  return (
    <div className="grounding-exclusion-box">
      <div className="grounding-exclusion-title">Well-Tested Exclusion</div>
      <div>
        {summary.maxWellTestedExcluded === null
          ? 'No exclusion diagnostics recorded (debate predates tier-based exclusion — only the greatest-hits list was applied).'
          : <>Pre-filtered up to <strong>{summary.maxWellTestedExcluded}</strong> well-tested + <strong>{summary.maxGreatestHitsExcluded}</strong> greatest-hits nodes per turn; boost promoted <strong>{promoted}</strong> under-tested node{promoted !== 1 ? 's' : ''}</>}
      </div>
      <div>
        <strong>{summary.citedWellTested}</strong> of {summary.citedBdi} cited BDI nodes are currently well-tested
      </div>
      {summary.citedWellTested * 2 > summary.citedBdi && (
        <div className="grounding-exclusion-warning">
          Well-tested nodes still dominate the cited grounding — the exclusion did not reach its goal for this debate
        </div>
      )}
    </div>
  );
}

// Detail-header POV camp description, or nothing for a node with no camp owner (e.g. sit-*).
function CampDescCell({ nodeId }: { nodeId: string }) {
  const topic = useTopic();
  const desc = povCampDescFromNodeId(topic, nodeId);
  if (!desc) return null;
  return <span className="grounding-detail-camp">{desc}</span>;
}

/** How long the 4 taxonomy files may take before the table says names could not be loaded (Design, t/1999). */
export const LABEL_LOAD_TIMEOUT_MS = 15_000;

type LabelStatus = 'loading' | 'loaded' | 'partial' | 'failed';

/** Loads the 4 taxonomy files for node labels and the debate-tested tier. 'failed' means nothing usable came back
 *  (every file rejected or lacked a node list) or the load did not settle in LABEL_LOAD_TIMEOUT_MS; 'partial' means
 *  1 to 3 of the 4 files came back, so rows from the missing files show raw ids. A single missing label in a file that
 *  loaded is not a failure. A late success after a timeout still applies. `retry` starts the load again. */
function useTaxonomyLabels() {
  const [labelMap, setLabelMap] = useState<Map<string, string>>(new Map());
  const [nodeTestedMap, setNodeTestedMap] = useState<Map<string, DebateTestedTier>>(new Map());
  const [status, setStatus] = useState<LabelStatus>('loading');
  // How many of the 4 files came back with a nodes array; null until the load settles.
  const [filesWithNodes, setFilesWithNodes] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => { if (!cancelled) setStatus((s) => (s === 'loading' ? 'failed' : s)); }, LABEL_LOAD_TIMEOUT_MS);
    void (async () => {
      const loadWithRecorder = (name: string) => api.loadTaxonomyFile(name).catch((err) => {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'groundingPanel', level: 'warn', message: `Failed to load taxonomy file: ${name}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
        return null;
      });
      const files = await Promise.all([
        loadWithRecorder('accelerationist'),
        loadWithRecorder('safetyist'),
        loadWithRecorder('skeptic'),
        loadWithRecorder('situations'),
      ]);
      if (cancelled) return;
      const m = new Map<string, string>();
      const tested = new Map<string, DebateTestedTier>();
      let withNodes = 0;
      for (const f of files) {
        const nodes = (f as { nodes?: { id: string; label: string; graph_attributes?: { debate_tested?: { tier?: DebateTestedTier } } }[] } | null)?.nodes;
        if (!Array.isArray(nodes)) continue;
        withNodes++;
        for (const n of nodes) {
          if (n.id && n.label) m.set(n.id, n.label);
          const tier = n.graph_attributes?.debate_tested?.tier;
          if (n.id && tier) tested.set(n.id, tier);
        }
      }
      clearTimeout(timer);
      setLabelMap(m);
      setNodeTestedMap(tested);
      setFilesWithNodes(withNodes);
      setStatus(withNodes === 0 ? 'failed' : withNodes < 4 ? 'partial' : 'loaded');
    })();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [attempt]);

  const retry = () => { setStatus('loading'); setFilesWithNodes(null); setAttempt((n) => n + 1); };
  return { labelMap, nodeTestedMap, status, filesWithNodes, retry };
}

// t/1999: a row whose id has no label shows the raw id. Say so once per panel (not per row), with how many of the
// 4 taxonomy files returned a node list, so an empty or refused load (e.g. signed-out) is visible instead of silent.
// Nothing is reported while the labels are still loading.
function useWarnUnlabelledOnce(rows: { id: string; label: string }[], status: LabelStatus, filesWithNodes: number | null) {
  const warned = useRef(false);
  useEffect(() => {
    if (status === 'loading' || warned.current) return;
    const unlabelled = rows.filter((r) => r.label === r.id).map((r) => r.id);
    if (unlabelled.length === 0) return;
    warned.current = true;
    const files = filesWithNodes === null ? 'the taxonomy files did not finish loading' : `${filesWithNodes} of 4 taxonomy files returned a node list`;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'groundingPanel', level: 'warn',
      message: `Grounding table: ${unlabelled.length} of ${rows.length} node ids have no label and show as raw ids (${files}). First: ${unlabelled.slice(0, 5).join(', ')}`,
    });
  }, [rows, status, filesWithNodes]);
}

/** t/1999 (Design): one polite announcement of the load (not one per row), plus the failed state's own status line. */
function LabelLoadStatus({ status, retry }: { status: LabelStatus; retry: () => void }) {
  // The failed and partial notes are their own status lines, so the hidden one stays empty for them.
  const announcement = { loading: 'Loading names', loaded: 'Names loaded', partial: '', failed: '' }[status];
  const note = { failed: 'Names could not be loaded. Showing ids.', partial: 'Some names could not be loaded. Those rows show ids.' }[status as 'failed' | 'partial'];
  return (
    <>
      <span className="grounding-sr-only" role="status">{announcement}</span>
      {note && (
        <div className="grounding-names-failed" role="status">
          {note}{' '}
          <button type="button" className="grounding-retry-link" onClick={retry}>Try again</button>
        </div>
      )}
    </>
  );
}

export function GroundingPanel({ debate }: { debate: DebateSession }) {
  const topic = useTopic();
  const speakerLabel = useSpeakerLabel();
  const [sortCol, setSortCol] = useState<'count' | 'id' | 'label'>('count');
  const [sortAsc, setSortAsc] = useState(false);
  const [filter, setFilter] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const { labelMap, nodeTestedMap, status, filesWithNodes, retry } = useTaxonomyLabels();

  const entryIndexMap = useMemo(() => {
    const m = new Map<string, number>();
    for (let i = 0; i < debate.transcript.length; i++) {
      m.set(debate.transcript[i].id, i + 1);
    }
    return m;
  }, [debate.transcript]);

  const { rows, detailMap } = useMemo(() => {
    const counts = new Map<string, number>();
    const details = new Map<string, RefDetail[]>();

    for (const entry of debate.transcript) {
      if (!entry.taxonomy_refs || entry.taxonomy_refs.length === 0) continue;
      const idx = entryIndexMap.get(entry.id) ?? 0;
      for (const ref of entry.taxonomy_refs) {
        const nid = ref.node_id;
        counts.set(nid, (counts.get(nid) ?? 0) + 1);
        if (!details.has(nid)) details.set(nid, []);
        details.get(nid)!.push({
          entryId: entry.id,
          stmtId: `S${idx}`,
          speaker: speakerLabel(entry.speaker),
          relevance: ref.relevance ?? '',
        });
      }
    }

    const r = Array.from(counts.entries()).map(([id, count]) => ({
      id,
      label: labelMap.get(id) ?? id,
      count,
    }));

    return { rows: r, detailMap: details };
  }, [debate.transcript, labelMap, entryIndexMap]);

  useWarnUnlabelledOnce(rows, status, filesWithNodes);

  const testingLevels = useMemo(() => {
    const m = new Map<string, TestingInfo>();
    for (const row of rows) {
      const info = testingLevelFromTier(nodeTestedMap.get(row.id));
      if (info) m.set(row.id, info);
    }
    return m;
  }, [rows, nodeTestedMap]);

  const filtered = useMemo(() => {
    let result = rows;
    if (filter) {
      const q = filter.toLowerCase();
      result = result.filter(r => r.id.toLowerCase().includes(q) || r.label.toLowerCase().includes(q));
    }
    result.sort((a, b) => {
      let cmp = 0;
      if (sortCol === 'count') cmp = a.count - b.count;
      else if (sortCol === 'id') cmp = a.id.localeCompare(b.id);
      else cmp = a.label.localeCompare(b.label);
      return sortAsc ? cmp : -cmp;
    });
    return result;
  }, [rows, filter, sortCol, sortAsc]);

  const handleSort = (col: typeof sortCol) => {
    if (sortCol === col) setSortAsc(!sortAsc);
    else { setSortCol(col); setSortAsc(col !== 'count'); }
  };

  const selectedDetails = selectedNodeId ? detailMap.get(selectedNodeId) ?? [] : [];
  const selectedTesting = selectedNodeId ? testingLevels.get(selectedNodeId) : undefined;

  // Hook must precede the `if (rows.length === 0)` early return (rules-of-hooks, t/2299).
  // Compute lineage effectiveness from injection manifests (same logic as calibrationLogger).
  const lineageEffectiveness = useMemo(
    () => computeLineageEffectiveness(debate.transcript),
    [debate.transcript],
  );
  const wellTestedExclusion = useMemo(
    () => computeWellTestedExclusion(debate, rows.map(r => r.id), nodeTestedMap, topic),
    [debate, rows, nodeTestedMap, topic],
  );

  if (rows.length === 0) {
    return <div className="grounding-empty">No taxonomy references found in this debate.</div>;
  }

  const sortArrow = (col: typeof sortCol) => sortCol === col ? (sortAsc ? ' ▲' : ' ▼') : '';
  const statementsWithRefs = debate.transcript.filter(e => e.taxonomy_refs?.length > 0).length;

  return (
    <div className="grounding-root">
      {lineageEffectiveness && (
        <div className="grounding-lineage-box">
          <div className="grounding-lineage-title">Lineage Boost Effectiveness</div>
          <div>
            Lineage boost promoted <strong>{lineageEffectiveness.promoted}</strong> node{lineageEffectiveness.promoted !== 1 ? 's' : ''};{' '}
            <strong className="grounding-lineage-cited">{lineageEffectiveness.promotedReferenced}</strong> cited ({(lineageEffectiveness.promotedRefRate * 100).toFixed(0)}%)
            {' vs. '}<strong>{(lineageEffectiveness.baselineRefRate * 100).toFixed(0)}%</strong> baseline reference rate
          </div>
          <div className="grounding-lineage-note">
            {lineageEffectiveness.promotedRefRate > lineageEffectiveness.baselineRefRate
              ? `Promoted nodes cited ${(lineageEffectiveness.promotedRefRate / Math.max(lineageEffectiveness.baselineRefRate, 0.001)).toFixed(1)}× more than baseline — boost is effective`
              : lineageEffectiveness.promotedRefRate === lineageEffectiveness.baselineRefRate
                ? 'Promoted node citation rate matches baseline'
                : 'Promoted nodes cited less than baseline — boost had limited effect'}
          </div>
        </div>
      )}
      <WellTestedExclusionBox summary={wellTestedExclusion} />
      <div className="grounding-summary">
        {rows.length} taxonomy nodes referenced across {statementsWithRefs} statement{statementsWithRefs !== 1 ? 's' : ''}
      </div>
      <input
        type="text"
        placeholder="Filter by node ID or label..."
        value={filter}
        onChange={e => setFilter(e.target.value)}
        className="grounding-filter"
      />
      <LabelLoadStatus status={status} retry={retry} />
      <div className="grounding-table-wrap">
        <table className="grounding-table">
          <thead>
            <tr>
              <th onClick={() => handleSort('count')} className="grounding-th-sortable grounding-th-count">Count{sortArrow('count')}</th>
              <th onClick={() => handleSort('id')} className="grounding-th-sortable">ID{sortArrow('id')}</th>
              <th onClick={() => handleSort('label')} className="grounding-th-sortable">Label{sortArrow('label')}</th>
              <th className="grounding-th-testing">Testing</th>
            </tr>
          </thead>
          <tbody aria-busy={status === 'loading'}>
            {filtered.map(row => {
              const testing = testingLevels.get(row.id);
              return (
                <tr
                  key={row.id}
                  className={`grounding-row ${selectedNodeId === row.id ? 'grounding-row-selected' : ''}`}
                  onClick={() => setSelectedNodeId(selectedNodeId === row.id ? null : row.id)}
                >
                  <td className="grounding-cell-count">{row.count}</td>
                  <td className="grounding-cell-id">{row.id}</td>
                  {/* t/1999: until the 4 taxonomy files have loaded (several MB each on the hosted page) say so, instead of
                      showing the raw id as if it were the label. */}
                  <td className="grounding-cell-label">
                    {status === 'loading' ? <span className="grounding-label-loading">Loading names…</span> : row.label}
                  </td>
                  <td className="grounding-cell-testing">
                    {testing && (
                      <span className={`grounding-testing-badge grounding-testing-${testing.level}`} title={testing.reason}>
                        {TESTING_BADGE_LABEL[testing.level]}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {selectedNodeId && selectedDetails.length > 0 && (
        <div className="grounding-detail">
          <div className="grounding-detail-header">
            <span className="grounding-detail-id">{selectedNodeId}</span>
            <span className="grounding-detail-label">{labelMap.get(selectedNodeId) ?? selectedNodeId}</span>
            <CampDescCell nodeId={selectedNodeId} />
            {selectedTesting && (
              <span className={`grounding-testing-badge grounding-testing-${selectedTesting.level}`} title={selectedTesting.reason}>
                {TESTING_BADGE_LABEL[selectedTesting.level]}
              </span>
            )}
            <span className="grounding-detail-count">{selectedDetails.length} reference{selectedDetails.length !== 1 ? 's' : ''}</span>
          </div>
          {selectedTesting && (
            <div className="grounding-testing-reason">{selectedTesting.reason}</div>
          )}
          <table className="grounding-detail-table">
            <thead>
              <tr>
                <th>Statement</th>
                <th>Speaker</th>
                <th>Reasoning</th>
              </tr>
            </thead>
            <tbody>
              {selectedDetails.map((d, i) => (
                <tr key={i}>
                  <td className="grounding-detail-entry">{d.stmtId}</td>
                  <td className="grounding-detail-speaker">{d.speaker}</td>
                  <td className="grounding-detail-relevance">{d.relevance || <span className="grounding-none">(none)</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
