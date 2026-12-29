/**
 * t/3657: which saved debates are not yet in the ideas' debate records. Read only: used by `backfillDebateTested.ts --list-unrecorded`
 * before a publication, to name the debates a backfill would add (see BACKFILL-DEBATE-RECORDS.md).
 */

import { collectSessionTaxonomyRefs, type HarvestableSession } from './harvestOnSave.js';
import { categoryToBdiImpact } from './debateTested.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import type { CampSlice } from './campSlice.js';
import type { PovNode } from './taxonomyTypes.js';

/** A saved debate as this listing reads it. */
export interface ListableSession extends HarvestableSession {
  id: string;
  title?: string;
  phase?: string;
  transcript?: Array<NonNullable<HarvestableSession['transcript']>[number] & { type?: string }>;
}

export interface UnrecordedDebate {
  file: string;
  id: string;
  title: string;
  /** The day the debate was created, as its entries would carry it. */
  date: string;
  /** It has a concluding turn. */
  finished: boolean;
  phase: string;
  /** Ideas it cites that can hold a record. */
  ideas: number;
  /** Of those, the ones with no entry for this debate. */
  missing: number;
  /** Some idea already has an entry for it, so its id and date are public once that record is published. */
  listed: boolean;
}

/**
 * The two things a backfill can add, which the PI answers separately (t/3657): `new`, debates no record names yet; `corrections`,
 * entries missing for debates already named.
 */
export const BACKFILL_PARTS = ['new', 'corrections', 'both'] as const;
export type BackfillPart = typeof BACKFILL_PARTS[number];

/** Every debate id that some idea's record already names. */
export function listedDebateIds(nodes: ReadonlyMap<string, PovNode>): Set<string> {
  const ids = new Set<string>();
  for (const node of nodes.values()) {
    for (const entry of node.graph_attributes?.debate_tested?.record ?? []) ids.add(entry.debate_id);
  }
  return ids;
}

function hasEntry(node: PovNode, debateId: string): boolean {
  return (node.graph_attributes?.debate_tested?.record ?? []).some(e => e.debate_id === debateId);
}

/** How many of the ideas a debate cites, that can hold a record, have no entry for it. */
export function missingEntries(nodes: ReadonlyMap<string, PovNode>, debateId: string, citedIds: readonly string[]): number {
  return citedIds.filter(id => {
    const node = nodes.get(id);
    return !!node && !!categoryToBdiImpact(node.category) && !hasEntry(node, debateId);
  }).length;
}

/** The debates that cite an idea holding no entry for them, oldest first. */
export function findUnrecordedDebates(
  nodes: ReadonlyMap<string, PovNode>,
  sessions: Iterable<{ file: string; session: ListableSession }>,
  camps: CampSlice = BUILTIN_AI_CONTEXT,
): UnrecordedDebate[] {
  const listed = listedDebateIds(nodes);
  const found: UnrecordedDebate[] = [];
  for (const { file, session } of sessions) {
    const refs = collectSessionTaxonomyRefs(session, camps);
    const missing = missingEntries(nodes, session.id, refs);
    if (missing === 0) continue;
    found.push({
      file,
      id: session.id,
      title: session.title ?? '(no title)',
      date: session.created_at?.slice(0, 10) ?? 'unknown',
      finished: (session.transcript ?? []).some(turn => turn.type === 'concluding'),
      phase: session.phase ?? 'unknown',
      ideas: refs.filter(id => !!categoryToBdiImpact(nodes.get(id)?.category ?? '')).length,
      missing,
      listed: listed.has(session.id),
    });
  }
  return found.sort((a, b) => a.date.localeCompare(b.date) || a.file.localeCompare(b.file));
}

/** The listing as printed, debates not yet named in any record first. Both groups need the PI's yes, asked separately (t/3657#3). */
export function formatUnrecorded(debates: readonly UnrecordedDebate[]): string {
  const line = (d: UnrecordedDebate): string => {
    const state = d.finished ? 'finished' : `NOT FINISHED (${d.phase})`;
    return `  ${d.date}  ${d.id}  ${state}  ${d.missing} of ${d.ideas} ideas  ${d.title}`;
  };
  const section = (heading: string, rows: readonly UnrecordedDebate[]): string[] => [`${heading}: ${rows.length}`, ...rows.map(line)];
  return [
    ...section('Debates in no idea\'s record', debates.filter(d => !d.listed)),
    ...section('Debates already in a record, with entries missing', debates.filter(d => d.listed)),
  ].join('\n');
}
