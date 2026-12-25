// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The section body behind every registry Component (t/1829). It pulls in the whole overview router
 * (every section's code), so diagnosticsRegistry.tsx loads this module only through a dynamic import().
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { isElectronMode } from '@bridge';
import type { DebateSession } from '../../types/debate';
import { OverviewTabRouter } from './window/OverviewTabRouter';
import { loadTaxNodesData } from './window/loadTaxNodes';
import { computePerTurnUtilities } from './window/perTurnUtilities';
import type { DiagnosticsSectionDef, DiagnosticsSectionHostProps } from './diagnosticsRegistry';
import { useTopic } from '../../topic/TopicProvider';
import { useCampFacts } from './camps';

/** The metadata the body needs from its registry entry. */
export type SectionSpec = Pick<DiagnosticsSectionDef, 'id' | 'label' | 'visible' | 'availability'>;

const NOOP = () => { /* workspace host has no tab switching or selection pane */ };

function DesktopOnlyNote({ label }: { label: string }) {
  return <p className="ovr-italic-muted">{label} is available in the desktop app only.</p>;
}

function NoDataNote({ label }: { label: string }) {
  return <p className="ovr-italic-muted">No {label} data recorded for this debate.</p>;
}

export function DiagnosticsSectionBody({ spec: def, debate: debateProp, host, onSelectEntry }: DiagnosticsSectionHostProps & { spec: SectionSpec }) {
  const campKeys = useCampFacts().keys;
  const id = def.id;
  const topic = useTopic();
  const [debate, setDebate] = useState(debateProp);
  useEffect(() => { setDebate(debateProp); }, [debateProp]);
  const [nodeLabels, setNodeLabels] = useState<Map<string, string>>(new Map());
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [anFilterNodeId, setAnFilterNodeId] = useState('');
  const [anFilterMode, setAnFilterMode] = useState<'all' | 'unattributed' | 'novel' | 'anchored'>('all');
  const [speakerFilter, setSpeakerFilter] = useState<string | null>(null);
  const [selectedEntry, setSelected] = useState<string | null>(null);

  useEffect(() => {
    const signal = { cancelled: false };
    void loadTaxNodesData(signal, campKeys).then(r => { if (r && !signal.cancelled) setNodeLabels(r.labels); });
    return () => { signal.cancelled = true; };
  }, [campKeys]);

  const handleUpdateSubScore = useCallback((nodeId: string, key: string, value: number) => {
    setDebate(prev => {
      if (!prev.argument_network) return prev;
      const nodes = prev.argument_network.nodes.map(n => {
        if (n.id !== nodeId || !n.bdi_sub_scores) return n;
        const updated = { ...n.bdi_sub_scores, [key]: value };
        const vals = Object.values(updated).filter((v): v is number => v != null);
        const avg = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : n.base_strength;
        return { ...n, bdi_sub_scores: updated, base_strength: avg };
      });
      return { ...prev, argument_network: { ...prev.argument_network, nodes } };
    });
  }, []);
  const setSelectedEntry = useCallback((entryId: string | null) => {
    setSelected(entryId);
    if (entryId && onSelectEntry) onSelectEntry(entryId);
  }, [onSelectEntry]);

  const an = debate.argument_network;
  const perTurnUtilities = useMemo(() => computePerTurnUtilities(debate, an), [debate, an]);

  if (def.availability === 'desktop-only' && !isElectronMode()) return <DesktopOnlyNote label={def.label} />;
  if (!def.visible(debate, topic)) return <NoDataNote label={def.label} />;

  return (
    <div className="diag-section-host" data-diagnostics-section={id} data-host={host}>
      <OverviewTabRouter
        debate={debate}
        an={an}
        commitments={debate.commitments}
        effectiveOverviewTab={id}
        selectedEntry={selectedEntry}
        setSelectedEntry={setSelectedEntry}
        setOverviewTab={NOOP}
        setLocalOverride={NOOP}
        focusedNodeId={focusedNodeId}
        setFocusedNodeId={setFocusedNodeId}
        anFilterMode={anFilterMode}
        anFilterNodeId={anFilterNodeId}
        setAnFilterMode={setAnFilterMode}
        setAnFilterNodeId={setAnFilterNodeId}
        handleUpdateSubScore={handleUpdateSubScore}
        transcriptSpeakerFilter={speakerFilter}
        setTranscriptSpeakerFilter={setSpeakerFilter}
        perTurnUtilities={perTurnUtilities}
        nodeLabels={nodeLabels}
        searchQuery=""
        hideNoDiagnosticsNote
      />
    </div>
  );
}
