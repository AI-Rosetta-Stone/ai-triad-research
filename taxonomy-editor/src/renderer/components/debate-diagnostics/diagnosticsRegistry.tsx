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
 * - Metadata (ids, labels, counts, visibility) is eager; each Component is a lazy chunk (t/1829), so
 *   importing this module pulls in no section code.
 * - The section id is also the heading anchor in docs/debate-how-theory-and-mechanisms.md (t/1811).
 */

import React from 'react';
import type { DebateSession } from '../../types/debate';
import { normalizeSteelmanTargetIn } from '@lib/debate/steelman';
import type { TopicContext } from '@lib/topic/browser';
import type { OverviewTab } from './window/types';
import { hasGapData } from './window/publicProjection';
import type { SectionSpec } from './diagnosticsSectionBody'; // type only: erased, no runtime import

export type DiagnosticsGroup = 'debate' | 'evidence' | 'engine';
export type DiagnosticsSectionId = OverviewTab;

/** Section headers as the window shows them. */
export const DIAGNOSTICS_GROUP_HEADERS: Record<DiagnosticsGroup, string> = {
  debate: 'DEBATE', evidence: 'EVIDENCE', engine: 'ENGINE',
};

/**
 * Which groups the hosted (web) build shows. PI decision D-111: Debate and Evidence are public,
 * Engine is desktop-only. The decision changes this constant, not the entries.
 */
export const HOSTED_DIAGNOSTICS_EXPOSURE: Record<DiagnosticsGroup, boolean> = {
  debate: true, evidence: true, engine: false,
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
  count?: (d: DebateSession, topic: TopicContext) => string | number | undefined;
  /** Short marker after the label (Extraction '⚠' on plateau). */
  badge?: (d: DebateSession) => string | undefined;
  visible: (d: DebateSession, topic: TopicContext) => boolean;
  /** 'desktop-only' needs Electron IPC; a host without it shows a one-line note, never an empty body. */
  availability: 'all' | 'desktop-only';
  Component: React.ComponentType<DiagnosticsSectionHostProps>;
}

// ---------------------------------------------------------------------------
// Visibility rules (moved verbatim from DiagnosticsWindow.tsx / useDiagnosticsState.ts)
// ---------------------------------------------------------------------------

const hasAn = (d: DebateSession): boolean => !!(d.argument_network && d.argument_network.nodes.length > 0);
const hasCommitments = (d: DebateSession): boolean => !!(d.commitments && Object.keys(d.commitments).length > 0);
const hasGaps = hasGapData;
const stmtCount = (d: DebateSession): number => d.transcript.filter(e => e.type === 'statement' || e.type === 'opening').length;
const groundedTurns = (d: DebateSession): number => d.transcript.reduce((n, e) => n + (e.taxonomy_refs?.length ? 1 : 0), 0);
/** Same rule as shared/Steelman.tsx steelmanCount, without importing that module (it carries SteelmansPanel); a test pins them equal. */
export const steelmanTotal = (d: DebateSession, topic: TopicContext): number =>
  (d.argument_network?.nodes ?? []).filter(n => normalizeSteelmanTargetIn(topic, n.steelman_of, '').target).length;
const lineageLen = (d: DebateSession): number => d.topic.critique?.lineage_frame?.length ?? 0;

// ---------------------------------------------------------------------------
// Section Component: one lazy chunk behind every entry (the spec picks the section)
// ---------------------------------------------------------------------------

type Spec = Omit<DiagnosticsSectionDef, 'Component' | 'availability'> & { availability?: DiagnosticsSectionDef['availability'] };

/** One lazy chunk, shared by every section (the router is one module), fetched on first mount. A failed import is
 *  forgotten so the next mount fetches again (t/1835: a rejected import must not stay cached). */
let bodyModule: Promise<typeof import('./diagnosticsSectionBody')> | null = null;
function loadBody(): Promise<typeof import('./diagnosticsSectionBody')> {
  bodyModule ??= import('./diagnosticsSectionBody').catch((err: unknown) => { bodyModule = null; throw err; });
  return bodyModule;
}

/**
 * A section Component. The React.lazy is made per mount, not once at module load: a rejected React.lazy stays
 * rejected, so after a chunk-load failure a host's Retry only works if the remount builds a fresh one. A host
 * (DebateWorkspace's error boundary) retries by remounting the Component, e.g. by bumping a key.
 */
function bodyFor(spec: SectionSpec): React.ComponentType<DiagnosticsSectionHostProps> {
  const Body = (props: DiagnosticsSectionHostProps) => {
    const Lazy = React.useMemo(() => React.lazy(async () => {
      const { DiagnosticsSectionBody } = await loadBody();
      const Bound = (p: DiagnosticsSectionHostProps) => <DiagnosticsSectionBody {...p} spec={spec} />;
      return { default: Bound };
    }), []);
    return <React.Suspense fallback={<p className="ovr-italic-muted">Loading {spec.label}…</p>}><Lazy {...props} /></React.Suspense>;
  };
  Body.displayName = `DiagnosticsSection(${spec.id})`;
  return Body;
}

// Order is the window's sidebar order: DEBATE, EVIDENCE, ENGINE.
const SPECS: readonly Spec[] = [
  { id: 'topic-scope', group: 'debate', label: 'Topic Scope', visible: d => !!d.topic?.scope },
  { id: 'argument-network', group: 'debate', label: 'Arg Net', visible: hasAn },
  { id: 'arg-strength', group: 'debate', label: 'Arg Strength', visible: hasAn },
  { id: 'commitments', group: 'debate', label: 'Commitments', visible: hasCommitments },
  { id: 'steelmans', group: 'debate', label: 'Steelmans', count: steelmanTotal, visible: (d, topic) => steelmanTotal(d, topic) > 0 },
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

export const DIAGNOSTICS_SECTIONS: readonly DiagnosticsSectionDef[] = SPECS.map(s => {
  const full = { availability: 'all' as const, ...s };
  return { ...full, Component: bodyFor(full) };
});

const SECTION_BY_ID = Object.fromEntries(DIAGNOSTICS_SECTIONS.map(s => [s.id, s])) as Record<DiagnosticsSectionId, DiagnosticsSectionDef>;

export function getDiagnosticsSection(id: DiagnosticsSectionId): DiagnosticsSectionDef {
  return SECTION_BY_ID[id];
}

export function isDiagnosticsSectionVisible(id: DiagnosticsSectionId, debate: DebateSession, topic: TopicContext): boolean {
  return SECTION_BY_ID[id].visible(debate, topic);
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
export function visibleDiagnosticsSections(debate: DebateSession, opts: { hosted: boolean; topic: TopicContext }): VisibleDiagnosticsSection[] {
  const out: VisibleDiagnosticsSection[] = [];
  for (const def of DIAGNOSTICS_SECTIONS) {
    if (opts.hosted && !HOSTED_DIAGNOSTICS_EXPOSURE[def.group]) continue;
    if (!def.visible(debate, opts.topic)) continue;
    const c = def.count?.(debate, opts.topic);
    out.push({ def, label: c === undefined ? def.label : `${def.label} (${c})`, badge: def.badge?.(debate) });
  }
  return out;
}
