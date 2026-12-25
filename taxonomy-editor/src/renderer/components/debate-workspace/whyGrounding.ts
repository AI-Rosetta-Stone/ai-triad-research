// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1683 (docs/ux/debate-why-tab.md §3, §6, §7): what each camp's case is grounded in, from the taxonomy_refs of the camp's own statements.
// `groundingFor` is the shared pure function in lib/debate/grounding.ts (Debate Engine, #6436); this file keeps the hook and the camp list.

import { useEffect, useMemo, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TranscriptEntry } from '@lib/debate/types';
import { groundingFor, type GroundingCategory, type GroundingLookup, type GroundingNode, type GroundingTier } from '@lib/debate/grounding';

export type { GroundingCategory, GroundingLookup, GroundingNode, GroundingTier, GroundingRef } from '@lib/debate/grounding';
import type { CampSlice } from '@lib/debate/campSlice';
import { useTopic } from '../../topic/TopicProvider'; // t/2778: the hooks' camps and prefixes come from this document's topic

export const UNKNOWN_NODE_LABEL = 'unknown node';
/** The BDI groups in the taxonomy's order, then Situations. */
export const CATEGORY_ORDER: readonly GroundingCategory[] = ['beliefs', 'desires', 'intentions', 'situations', 'other'];
export const CATEGORY_LABEL: Record<GroundingCategory, string> = { beliefs: 'Beliefs', desires: 'Desires', intentions: 'Intentions', situations: 'Situations', other: 'Other' };
/** The camps a debate has, in the order of the sub-tabs. */
export const WHY_CAMPS: readonly { id: string; label: string }[] = [
  { id: 'accelerationist', label: 'Accelerationist' }, { id: 'safetyist', label: 'Safetyist' }, { id: 'skeptic', label: 'Skeptic' },
];

const byRefsThenId = (a: GroundingNode, b: GroundingNode): number => b.refs.length - a.refs.length || a.id.localeCompare(b.id);

/** The camp's nodes in BDI order, a group with none omitted, rows by reference count then id. */
export function groupsOf(nodes: readonly GroundingNode[]): { category: GroundingCategory; nodes: GroundingNode[] }[] {
  return CATEGORY_ORDER
    .map(category => ({ category, nodes: nodes.filter(n => n.category === category).sort(byRefsThenId) }))
    .filter(g => g.nodes.length > 0);
}

export interface CampWhy { camp: { id: string; label: string }; nodes: GroundingNode[] }
export type WhyState =
  | { status: 'hidden' }
  | { status: 'loading' }
  | { status: 'ready'; camps: CampWhy[]; total: number; taxonomyLoaded: boolean };

const CAMP_IDS = WHY_CAMPS.map(c => c.id);

interface TaxonomyNode { id: string; label?: string; graph_attributes?: { debate_tested?: { tier?: GroundingTier } } }

function recordWarn(message: string, err: unknown): void {
  const e = err as Error;
  getGlobalRecorder()?.record({ type: 'system.error', component: 'whyTab', level: 'warn', message, error: { name: e?.name ?? 'Error', message: String(err), stack: e?.stack } });
}

/** Labels and testing tiers are read from the four taxonomy files at render time (not stored on the debate). Null when none of them loaded. */
let cachedLookup: Promise<GroundingLookup | null> | null = null;
/** The taxonomy does not change while the app runs: read it once. A read where no file loaded is not kept, so the next debate tries again. */
function lookupOnce(campKeys: readonly string[]): Promise<GroundingLookup | null> {
  if (!cachedLookup) cachedLookup = loadLookup([...campKeys, 'situations']).then(l => { if (!l) cachedLookup = null; return l; });
  return cachedLookup;
}
/** For tests. */
export function resetWhyLookup(): void { cachedLookup = null; }

async function loadLookup(names: readonly string[]): Promise<GroundingLookup | null> {
  const files = await Promise.all(names.map(name => Promise.resolve().then(() => api.loadTaxonomyFile(name)).catch((err: unknown) => { recordWarn(`Failed to load taxonomy file: ${name} (the Why tab shows ids without labels for its nodes)`, err); return null; })));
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
export function hasCampRefs(transcript: readonly TranscriptEntry[] | undefined, campIds: readonly string[] = CAMP_IDS): boolean {
  return !!transcript?.some(e => campIds.includes(e.speaker) && (e.taxonomy_refs?.length ?? 0) > 0);
}

/** The document topic's camps in declared order, as the sub-tabs list them (t/2778, TL ruling t/2763: the hooks read useTopic()). */
function useTopicWhyCamps(): { topic: CampSlice; camps: readonly { id: string; label: string }[]; ids: readonly string[] } {
  const topic = useTopic();
  return useMemo(() => {
    const camps = topic.camps.map(c => ({ id: c.key, label: c.label }));
    return { topic, camps, ids: camps.map(c => c.id) };
  }, [topic]);
}

/** The Why state without the unknown-node log: for a second reader of it (the in-debate find counter, t/1699), so a node is logged once. */
export function useWhyCamps(transcript: readonly TranscriptEntry[] | undefined): WhyState {
  const topicCamps = useTopicWhyCamps();
  const has = hasCampRefs(transcript, topicCamps.ids);
  const [lookup, setLookup] = useState<{ lookup: GroundingLookup | null } | null>(null);
  useEffect(() => {
    if (!has) return;
    let cancelled = false;
    setLookup(null);
    // loadLookup never rejects (each file's failure is logged and degrades to ids without labels), so there is no failed state: docs/ux/debate-why-tab.md §6.
    void lookupOnce(topicCamps.ids).then(l => { if (!cancelled) setLookup({ lookup: l }); });
    return () => { cancelled = true; };
  }, [has, topicCamps.ids]);
  return useWhyState(has, transcript, lookup, topicCamps);
}

export function useWhyGrounding(transcript: readonly TranscriptEntry[] | undefined): WhyState {
  const state = useWhyCamps(transcript);
  // A node id the taxonomy does not have shows as 'unknown node' and is logged once (Tech Lead ruling on t/1683).
  useEffect(() => {
    if (state.status !== 'ready' || !state.taxonomyLoaded) return;
    const unknown = new Set(state.camps.flatMap(c => c.nodes.filter(n => !n.labelKnown).map(n => n.id)));
    for (const id of unknown) recordWarn(`Taxonomy node ${id} is not in the taxonomy files; the Why tab shows it as '${UNKNOWN_NODE_LABEL}' (WARN: fallback)`, id);
  }, [state]);
  return state;
}

function useWhyState(
  has: boolean,
  transcript: readonly TranscriptEntry[] | undefined,
  lookup: { lookup: GroundingLookup | null } | null,
  topicCamps: ReturnType<typeof useTopicWhyCamps>,
): WhyState {
  return useMemo((): WhyState => {
    if (!has || !transcript) return { status: 'hidden' };
    if (lookup === null) return { status: 'loading' };
    const l = lookup.lookup ?? NO_TAXONOMY;
    const { topic, camps: whyCamps, ids } = topicCamps;
    const camps = whyCamps.map(camp => ({ camp, nodes: groundingFor(transcript, l, { speakers: [camp.id], camps: topic }).nodes })).filter(c => c.nodes.length > 0);
    const total = groundingFor(transcript, l, { speakers: ids, camps: topic }).nodes.length;
    return { status: 'ready', camps, total, taxonomyLoaded: lookup.lookup !== null };
  }, [has, transcript, lookup, topicCamps]);
}
