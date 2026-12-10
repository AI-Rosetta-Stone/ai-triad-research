// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The Diagnostics sections as one ordered registry (t/1810, part of t/1808).
 *
 * Two hosts render from it: the Diagnostics window's sidebar and the debate workspace's
 * "How (details)" outline item, so the two lists cannot drift. Each entry carries its group, label,
 * count/badge, visibility rule and a Component that renders inside a plain div given only the debate.
 *
 * - `availability` is what a section NEEDS ('desktop-only' = Electron IPC).
 * - `HOSTED_DIAGNOSTICS_EXPOSURE` is what the PI lets the hosted build SHOW (per group, D-111).
 * - The section id is also the heading anchor in docs/debate-how-theory-and-mechanisms.md (t/1811).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { isElectronMode } from '@bridge';
import type { DebateSession } from '../../types/debate';
import { steelmanCount } from '../shared/Steelman';
import { OverviewTabRouter } from './window/OverviewTabRouter';
import { loadTaxNodesData } from './window/loadTaxNodes';
import { computePerTurnUtilities } from './window/perTurnUtilities';
import type { OverviewTab } from './window/types';

export type DiagnosticsGroup = 'debate' | 'evidence' | 'engine';
export type DiagnosticsSectionId = OverviewTab;

/** Section headers as the window shows them. */
export const DIAGNOSTICS_GROUP_HEADERS: Record<DiagnosticsGroup, string> = {
  debate: 'DEBATE', evidence: 'EVIDENCE', engine: 'ENGINE',
};

/**
 * Which groups the hosted (web) build shows. All false until the PI answers D-111; the answer
 * changes this constant, not the entries.
 */
export const HOSTED_DIAGNOSTICS_EXPOSURE: Record<DiagnosticsGroup, boolean> = {
  debate: false, evidence: false, engine: false,
};

export interface DiagnosticsSectionHostProps {
  debate: DebateSession;
  host: 'window' | 'workspace';
  /** Workspace: a row (transcript, arg-net node, ...) was clicked, so the host can scroll to that turn. */
  onSelectEntry?: (entryId: string) => void;
}

export interface DiagnosticsSectionDef {
  id: DiagnosticsSectionId;
  group: DiagnosticsGroup;
  label: string;
  /** Rendered as ' (count)' after the label. */
  count?: (d: DebateSession) => string | number | undefined;
  /** Short marker after the label (Extraction '⚠' on plateau). */
  badge?: (d: DebateSession) => string | undefined;
  visible: (d: DebateSession) => boolean;
  /** 'desktop-only' needs Electron IPC; a host without it shows a one-line note, never an empty body. */
  availability: 'all' | 'desktop-only';
  Component: React.ComponentType<DiagnosticsSectionHostProps>;
}

// ---------------------------------------------------------------------------
// Visibility rules (moved verbatim from DiagnosticsWindow.tsx / useDiagnosticsState.ts)
// ---------------------------------------------------------------------------

const hasAn = (d: DebateSession): boolean => !!(d.argument_network && d.argument_network.nodes.length > 0);
const hasCommitments = (d: DebateSession): boolean => !!(d.commitments && Object.keys(d.commitments).length > 0);
const hasGaps = (d: DebateSession): boolean => !!(d.taxonomy_gap_analysis
  || (d.gap_injections && d.gap_injections.length > 0)
  || (d.cross_cutting_proposals && d.cross_cutting_proposals.length > 0));
const stmtCount = (d: DebateSession): number => d.transcript.filter(e => e.type === 'statement' || e.type === 'opening').length;
const groundedTurns = (d: DebateSession): number => d.transcript.reduce((n, e) => n + (e.taxonomy_refs?.length ? 1 : 0), 0);
const lineageLen = (d: DebateSession): number => d.topic.critique?.lineage_frame?.length ?? 0;

// ---------------------------------------------------------------------------
// Section body: the one Component every entry uses (the id picks the section)
// ---------------------------------------------------------------------------

const NOOP = () => { /* workspace host has no tab switching or selection pane */ };

function DesktopOnlyNote({ label }: { label: string }) {
  return <p className="ovr-italic-muted">{label} is available in the desktop app only.</p>;
}

function NoDataNote({ label }: { label: string }) {
  return <p className="ovr-italic-muted">No {label} data recorded for this debate.</p>;
}

function DiagnosticsSectionBody({ id, debate: debateProp, host, onSelectEntry }: DiagnosticsSectionHostProps & { id: DiagnosticsSectionId }) {
  const def = SECTION_BY_ID[id];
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
    void loadTaxNodesData(signal).then(r => { if (r && !signal.cancelled) setNodeLabels(r.labels); });
    return () => { signal.cancelled = true; };
  }, []);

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
  if (!def.visible(debate)) return <NoDataNote label={def.label} />;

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
      />
    </div>
  );
}

function bodyFor(id: DiagnosticsSectionId): React.ComponentType<DiagnosticsSectionHostProps> {
  const Body = (props: DiagnosticsSectionHostProps) => <DiagnosticsSectionBody {...props} id={id} />;
  Body.displayName = `DiagnosticsSection(${id})`;
  return Body;
}

type Spec = Omit<DiagnosticsSectionDef, 'Component' | 'availability'> & { availability?: DiagnosticsSectionDef['availability'] };

// Order is the window's sidebar order: DEBATE, EVIDENCE, ENGINE.
const SPECS: readonly Spec[] = [
  { id: 'topic-scope', group: 'debate', label: 'Topic Scope', visible: d => !!d.topic?.scope },
  { id: 'argument-network', group: 'debate', label: 'Arg Net', visible: hasAn },
  { id: 'arg-strength', group: 'debate', label: 'Arg Strength', visible: hasAn },
  { id: 'commitments', group: 'debate', label: 'Commitments', visible: hasCommitments },
  { id: 'steelmans', group: 'debate', label: 'Steelmans', count: steelmanCount, visible: d => steelmanCount(d) > 0 },
  { id: 'transcript', group: 'debate', label: 'Transcript', count: d => `${stmtCount(d)} stmts / ${d.transcript.length} total`, visible: () => true },
  { id: 'convergence', group: 'debate', label: 'Convergence', count: d => d.convergence_signals?.length ?? 0, visible: d => !!(d.convergence_signals && d.convergence_signals.length > 0) },
  { id: 'gaps', group: 'debate', label: 'Gaps', visible: hasGaps },
  { id: 'pov-progression', group: 'debate', label: 'Perspective Progression', visible: () => true },
  { id: 'reflections', group: 'debate', label: 'Post-Debate Reflections', visible: d => d.transcript.some(e => e.type === 'reflection') },
  { id: 'extraction', group: 'evidence', label: 'Extraction', badge: d => (d.extraction_summary?.plateau_detected === true ? '⚠' : undefined), visible: () => true },
  { id: 'grounding', group: 'evidence', label: 'Grounding', count: groundedTurns, visible: d => d.transcript.some(e => e.taxonomy_refs && e.taxonomy_refs.length > 0) },
  { id: 'lineage', group: 'evidence', label: 'Lineage', count: lineageLen, visible: d => lineageLen(d) > 0 },
  { id: 'utility', group: 'engine', label: 'Agent Utility', visible: hasAn },
  { id: 'exclusion-overview', group: 'engine', label: 'Exclusion Guard', visible: () => true },
  { id: 'emotional-register', group: 'engine', label: 'Emotional Register', visible: () => true },
  { id: 'adaptive', group: 'engine', label: 'Adaptive', visible: d => !!(d as unknown as Record<string, unknown>).adaptive_staging_diagnostics },
  { id: 'prompt-diff', group: 'engine', label: 'Prompt Diff', visible: () => true, availability: 'desktop-only' },
  { id: 'fr-context', group: 'engine', label: 'Flight Recorder', visible: () => true, availability: 'desktop-only' },
];

export const DIAGNOSTICS_SECTIONS: readonly DiagnosticsSectionDef[] = SPECS.map(s => ({
  availability: 'all' as const,
  ...s,
  Component: bodyFor(s.id),
}));

const SECTION_BY_ID = Object.fromEntries(DIAGNOSTICS_SECTIONS.map(s => [s.id, s])) as Record<DiagnosticsSectionId, DiagnosticsSectionDef>;

export function getDiagnosticsSection(id: DiagnosticsSectionId): DiagnosticsSectionDef {
  return SECTION_BY_ID[id];
}

export function isDiagnosticsSectionVisible(id: DiagnosticsSectionId, debate: DebateSession): boolean {
  return SECTION_BY_ID[id].visible(debate);
}

export interface VisibleDiagnosticsSection {
  def: DiagnosticsSectionDef;
  /** Label with ' (count)' appended when the section has one. */
  label: string;
  badge?: string;
}

/**
 * The sections a host lists for this debate, in registry order. On hosted, sections of a group the
 * PI has not exposed (HOSTED_DIAGNOSTICS_EXPOSURE) are dropped.
 */
export function visibleDiagnosticsSections(debate: DebateSession, opts: { hosted: boolean }): VisibleDiagnosticsSection[] {
  const out: VisibleDiagnosticsSection[] = [];
  for (const def of DIAGNOSTICS_SECTIONS) {
    if (opts.hosted && !HOSTED_DIAGNOSTICS_EXPOSURE[def.group]) continue;
    if (!def.visible(debate)) continue;
    const c = def.count?.(debate);
    out.push({ def, label: c === undefined ? def.label : `${def.label} (${c})`, badge: def.badge?.(debate) });
  }
  return out;
}
