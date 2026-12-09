// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1683 (docs/ux/debate-why-tab.md §3, §6, §7): what each camp's case is grounded in, from the taxonomy_refs of the camp's own statements.
// `groundingFor` is the renderer-local copy of the shared pure function Debate Engine is asked to own in lib/debate (the diagnostics Grounding panel should adopt it
// too, so the two cannot disagree). Same signature; when theirs lands this file keeps only the hook and the camp list.

import { useEffect, useMemo, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TranscriptEntry } from '@lib/debate/types';

export type GroundingTier = 'well_tested' | 'contested' | 'cited' | 'untested';
export type GroundingCategory = 'beliefs' | 'desires' | 'intentions' | 'situations' | 'other';
export interface GroundingLookup { label(id: string): string | undefined; tier(id: string): GroundingTier | undefined }
export interface GroundingRef { entryId: string; /** The stored 0-based index; the on-screen label is turnLabel(index). */ index: number; speaker: string; relevance: string }
export interface GroundingNode {
  id: string;
  /** The taxonomy label, or the node id when the lookup has none (then `labelKnown` is false and the tab shows 'unknown node'). */
  label: string;
  labelKnown: boolean;
  tier?: GroundingTier;
  category: GroundingCategory;
  refs: GroundingRef[];
}

export const UNKNOWN_NODE_LABEL = 'unknown node';
/** The BDI groups in the taxonomy's order, then Situations. */
export const CATEGORY_ORDER: readonly GroundingCategory[] = ['beliefs', 'desires', 'intentions', 'situations', 'other'];
export const CATEGORY_LABEL: Record<GroundingCategory, string> = { beliefs: 'Beliefs', desires: 'Desires', intentions: 'Intentions', situations: 'Situations', other: 'Other' };
/** The camps a debate has, in the order of the sub-tabs. */
export const WHY_CAMPS: readonly { id: string; label: string }[] = [
  { id: 'accelerationist', label: 'Accelerationist' }, { id: 'safetyist', label: 'Safetyist' }, { id: 'skeptic', label: 'Skeptic' },
];

/** From the node id `{pov}-{category}-{NNN}`; `sit-…` is a situation. */
export function categoryOf(id: string): GroundingCategory {
  if (/^sit-/.test(id)) return 'situations';
  const c = /^(?:acc|saf|skp)-(beliefs|desires|intentions)-/.exec(id)?.[1];
  return (c as GroundingCategory | undefined) ?? 'other';
}

/** One node per distinct node_id the (optionally filtered) statements cite, refs in transcript order. */
export function groundingFor(transcript: readonly TranscriptEntry[], lookup: GroundingLookup, opts: { speakers?: readonly string[] } = {}): { nodes: GroundingNode[] } {
  const byId = new Map<string, GroundingNode>();
  transcript.forEach((entry, index) => {
    if (opts.speakers && !opts.speakers.includes(entry.speaker)) return;
    for (const ref of entry.taxonomy_refs ?? []) {
      let node = byId.get(ref.node_id);
      if (!node) {
        const label = lookup.label(ref.node_id);
        const tier = lookup.tier(ref.node_id);
        node = { id: ref.node_id, label: label ?? ref.node_id, labelKnown: label !== undefined, ...(tier ? { tier } : {}), category: categoryOf(ref.node_id), refs: [] };
        byId.set(ref.node_id, node);
      }
      node.refs.push({ entryId: entry.id, index, speaker: entry.speaker, relevance: ref.relevance ?? '' });
    }
  });
  return { nodes: [...byId.values()] };
}

export interface CampWhy { camp: { id: string; label: string }; nodes: GroundingNode[] }
export type WhyState =
  | { status: 'hidden' }
  | { status: 'loading' }
  | { status: 'ready'; camps: CampWhy[]; total: number; taxonomyLoaded: boolean };

const TAXONOMY_FILES = ['accelerationist', 'safetyist', 'skeptic', 'situations'] as const;
const CAMP_IDS = WHY_CAMPS.map(c => c.id);

interface TaxonomyNode { id: string; label?: string; graph_attributes?: { debate_tested?: { tier?: GroundingTier } } }

function recordWarn(message: string, err: unknown): void {
  const e = err as Error;
  getGlobalRecorder()?.record({ type: 'system.error', component: 'whyTab', level: 'warn', message, error: { name: e?.name ?? 'Error', message: String(err), stack: e?.stack } });
}

/** Labels and testing tiers are read from the four taxonomy files at render time (not stored on the debate). Null when none of them loaded. */
let cachedLookup: Promise<GroundingLookup | null> | null = null;
/** The taxonomy does not change while the app runs: read it once. A read where no file loaded is not kept, so the next debate tries again. */
function lookupOnce(): Promise<GroundingLookup | null> {
  if (!cachedLookup) cachedLookup = loadLookup().then(l => { if (!l) cachedLookup = null; return l; });
  return cachedLookup;
}
/** For tests. */
export function resetWhyLookup(): void { cachedLookup = null; }

async function loadLookup(): Promise<GroundingLookup | null> {
  const files = await Promise.all(TAXONOMY_FILES.map(name => Promise.resolve().then(() => api.loadTaxonomyFile(name)).catch((err: unknown) => { recordWarn(`Failed to load taxonomy file: ${name} (the Why tab shows ids without labels for its nodes)`, err); return null; })));
  const labels = new Map<string, string>();
  const tiers = new Map<string, GroundingTier>();
  let loaded = 0;
  for (const f of files) {
    const nodes = (f as { nodes?: TaxonomyNode[] } | null)?.nodes;
    if (!Array.isArray(nodes)) continue;
    loaded++;
    for (const n of nodes) {
      if (n.id && n.label) labels.set(n.id, n.label);
      const tier = n.graph_attributes?.debate_tested?.tier;
      if (n.id && tier) tiers.set(n.id, tier);
    }
  }
  return loaded === 0 ? null : { label: id => labels.get(id), tier: id => tiers.get(id) };
}

const NO_TAXONOMY: GroundingLookup = { label: () => undefined, tier: () => undefined };

/** Whether any camp statement cites a node: without one the tab is not shown (and no taxonomy is read). */
export function hasCampRefs(transcript: readonly TranscriptEntry[] | undefined): boolean {
  return !!transcript?.some(e => CAMP_IDS.includes(e.speaker) && (e.taxonomy_refs?.length ?? 0) > 0);
}

export function useWhyGrounding(transcript: readonly TranscriptEntry[] | undefined): WhyState {
  const has = hasCampRefs(transcript);
  const [lookup, setLookup] = useState<{ lookup: GroundingLookup | null } | null>(null);
  useEffect(() => {
    if (!has) return;
    let cancelled = false;
    setLookup(null);
    // loadLookup never rejects (each file's failure is logged and degrades to ids without labels), so there is no failed state: docs/ux/debate-why-tab.md §6.
    void lookupOnce().then(l => { if (!cancelled) setLookup({ lookup: l }); });
    return () => { cancelled = true; };
  }, [has]);
  const state = useWhyState(has, transcript, lookup);
  // A node id the taxonomy does not have shows as 'unknown node' and is logged once (Tech Lead ruling on t/1683).
  useEffect(() => {
    if (state.status !== 'ready' || !state.taxonomyLoaded) return;
    const unknown = new Set(state.camps.flatMap(c => c.nodes.filter(n => !n.labelKnown).map(n => n.id)));
    for (const id of unknown) recordWarn(`Taxonomy node ${id} is not in the taxonomy files; the Why tab shows it as '${UNKNOWN_NODE_LABEL}' (WARN: fallback)`, id);
  }, [state]);
  return state;
}

function useWhyState(has: boolean, transcript: readonly TranscriptEntry[] | undefined, lookup: { lookup: GroundingLookup | null } | null): WhyState {
  return useMemo((): WhyState => {
    if (!has || !transcript) return { status: 'hidden' };
    if (lookup === null) return { status: 'loading' };
    const l = lookup.lookup ?? NO_TAXONOMY;
    const camps = WHY_CAMPS.map(camp => ({ camp, nodes: groundingFor(transcript, l, { speakers: [camp.id] }).nodes })).filter(c => c.nodes.length > 0);
    const total = groundingFor(transcript, l, { speakers: CAMP_IDS }).nodes.length;
    return { status: 'ready', camps, total, taxonomyLoaded: lookup.lookup !== null };
  }, [has, transcript, lookup]);
}
