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

/** Every debate id that some idea's record already names. */
function listedDebateIds(nodes: ReadonlyMap<string, PovNode>): Set<string> {
  const ids = new Set<string>();
  for (const node of nodes.values()) {
    for (const entry of node.graph_attributes?.debate_tested?.record ?? []) ids.add(entry.debate_id);
  }
  return ids;
}

function hasEntry(node: PovNode, debateId: string): boolean {
  return (node.graph_attributes?.debate_tested?.record ?? []).some(e => e.debate_id === debateId);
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
    const cited = collectSessionTaxonomyRefs(session, camps)
      .map(id => nodes.get(id))
      .filter((node): node is PovNode => !!node && !!categoryToBdiImpact(node.category));
    const missing = cited.filter(node => !hasEntry(node, session.id)).length;
    if (missing === 0) continue;
    found.push({
      file,
      id: session.id,
      title: session.title ?? '(no title)',
      date: session.created_at?.slice(0, 10) ?? 'unknown',
      finished: (session.transcript ?? []).some(turn => turn.type === 'concluding'),
      phase: session.phase ?? 'unknown',
      ideas: cited.length,
      missing,
      listed: listed.has(session.id),
    });
  }
  return found.sort((a, b) => a.date.localeCompare(b.date) || a.file.localeCompare(b.file));
}

/** The listing as printed. Debates not yet named in any record come first: they are the ones that need the PI's yes. */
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
