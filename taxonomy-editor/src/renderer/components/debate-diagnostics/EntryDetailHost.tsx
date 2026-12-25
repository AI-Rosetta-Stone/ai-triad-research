// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The heavy half of the host-able entry detail (t/1849): it owns the state EntryDetailRouter needs (the window keeps that
 * in useDiagnosticsState) and renders the same router, so the window and the workspace show one component. Hosts load it
 * through `EntryDetail` in ./entryDetail, never by importing this file.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TaxRefEdge } from '../taxonomy/TaxonomyRefDetail';
import { EntryDetailRouter } from './window/EntryDetailRouter';
import { loadTaxNodesData, loadPolicyData, loadEdgesData } from './window/loadTaxNodes';
import { computePerTurnUtilities } from './window/perTurnUtilities';
import { deriveProxiedModeratorTrace } from './window/entryDerivations';
import type { EntryTab } from './window/types';
import { useCommunityDiagnostics } from './community/useCommunityDiagnostics';
import { CommunityDiagnosticsNotice } from './community/CommunityDiagnosticsNotice';
import { ENGINE_DETAILS_NOTE, HOSTED_ENTRY_ENGINE_TABS, isEntryTab, type EntryDetailHostProps } from './entryDetail';
import { useCampFacts } from './camps';

const NOOP = () => { /* the workspace has no overview tab or selection pane to drive */ };
type PolicyMap = Map<string, { id: string; action: string; source_povs: string[]; member_count: number }>;

function startTab(initial: EntryTab | undefined, hosted: boolean): EntryTab {
  if (!isEntryTab(initial)) return 'details';
  return hosted && HOSTED_ENTRY_ENGINE_TABS.includes(initial) ? 'details' : initial;
}

export function EntryDetailHost({ debate: itemDebate, entryId, host, hosted, onSelectEntry, initialTab, onTabChange }: EntryDetailHostProps) {
  const campKeys = useCampFacts().keys;
  const { debate, state: diagState, retry } = useCommunityDiagnostics(itemDebate);
  const [entryTab, setTab] = useState<EntryTab>(() => startTab(initialTab, hosted));
  useEffect(() => { setTab(startTab(initialTab, hosted)); }, [initialTab, hosted]);
  // A deep link to a hidden tab is replaced in the host's URL by the tab actually shown.
  useEffect(() => { if (isEntryTab(initialTab) && startTab(initialTab, hosted) !== initialTab) onTabChange?.('details'); }, [initialTab, hosted, onTabChange]);
  const setEntryTab = useCallback((tab: EntryTab) => { setTab(tab); onTabChange?.(tab); }, [onTabChange]);

  const [selectedTaxRefId, setSelectedTaxRefId] = useState<string | null>(null);
  const [selectedPolicyId, setSelectedPolicyId] = useState<string | null>(null);
  const [textCopyMenu, setTextCopyMenu] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => { setSelectedTaxRefId(null); setSelectedPolicyId(null); }, [entryId]);
  const tabContentRef = useRef<HTMLDivElement | null>(null);

  // Taxonomy, policy and edge data load on mount, not at import (t/1829).
  const [taxNodeMap, setTaxNodeMap] = useState<Map<string, Record<string, unknown>>>(new Map());
  const [nodeLabels, setNodeLabels] = useState<Map<string, string>>(new Map());
  const [policyMap, setPolicyMap] = useState<PolicyMap>(new Map());
  const [allEdges, setAllEdges] = useState<TaxRefEdge[]>([]);
  useEffect(() => {
    const signal = { cancelled: false };
    void (async () => {
      const tax = await loadTaxNodesData(signal, campKeys);
      if (tax && !signal.cancelled) { setTaxNodeMap(tax.nodeMap); setNodeLabels(tax.labels); }
      const pm = await loadPolicyData(signal);
      if (pm && !signal.cancelled) setPolicyMap(pm);
      const edges = await loadEdgesData(signal);
      if (edges && !signal.cancelled) setAllEdges(edges);
    })();
    return () => { signal.cancelled = true; };
  }, [campKeys]);

  const entryIdx = debate.transcript.findIndex(e => e.id === entryId);
  const entry = entryIdx >= 0 ? debate.transcript[entryIdx] : null;
  const an = debate.argument_network;
  const perTurnUtilities = useMemo(() => computePerTurnUtilities(debate, an), [debate, an]);
  const nodeWeights = useMemo(() => {
    const map = new Map<string, { confidence?: number; priority?: number; operationality?: number; category?: string }>();
    for (const [id, n] of taxNodeMap) {
      const rec = n as { confidence?: number; priority?: number; operationality?: number; category?: string };
      map.set(id, { confidence: rec.confidence, priority: rec.priority, operationality: rec.operationality, category: rec.category });
    }
    return map;
  }, [taxNodeMap]);
  const proxied = useMemo(() => deriveProxiedModeratorTrace(entry, debate), [entry, debate]);
  const setSelectedEntry = useCallback((id: string | null) => { if (id) onSelectEntry?.(id); }, [onSelectEntry]);

  if (!entry) return <p className="ovr-italic-muted" role="note">This entry is not in this debate.</p>;
  return (
    <>
    <CommunityDiagnosticsNotice state={diagState} onRetry={retry} />
    <EntryDetailRouter
      debate={debate}
      entry={entry}
      entryIdx={entryIdx}
      diag={debate.diagnostics?.entries[entry.id]}
      meta={entry.metadata as Record<string, unknown> | undefined}
      turnValTrail={debate.turn_validations?.[entry.id]}
      an={an}
      commitments={debate.commitments}
      entryTab={entryTab}
      setEntryTab={setEntryTab}
      effectiveOverviewTab="transcript"
      selectedEntry={entry.id}
      setSelectedEntry={setSelectedEntry}
      setOverviewTab={NOOP}
      setLocalOverride={NOOP}
      proxiedModeratorTrace={hosted ? null : proxied}
      taxNodeMap={taxNodeMap}
      policyMap={policyMap}
      allEdges={allEdges}
      nodeWeights={nodeWeights}
      selectedTaxRefId={selectedTaxRefId}
      setSelectedTaxRefId={setSelectedTaxRefId}
      selectedPolicyId={selectedPolicyId}
      setSelectedPolicyId={setSelectedPolicyId}
      textCopyMenu={textCopyMenu}
      setTextCopyMenu={setTextCopyMenu}
      tabContentRef={tabContentRef}
      searchQuery=""
      perTurnUtilities={perTurnUtilities}
      nodeLabels={nodeLabels}
      host={host}
      hiddenEntryTabs={hosted ? HOSTED_ENTRY_ENGINE_TABS : undefined}
      hiddenTabsNote={hosted ? ENGINE_DETAILS_NOTE : undefined}
    />
    </>
  );
}
