// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Entity mentions in a debate (t/1601, parent t/1599: the outline's Terms section).
 *
 * `findEntityMentions(transcript, synthesis, registry)` returns the approved registry entities (people, institutions,
 * legislation, events, artifacts) a debate mentions: where in the transcript (turn indexes), the first turn, how many
 * times, and which synthesis sections name them. It is a thin wrapper over lib/entities/aliasScan (Shared Lib's matcher):
 * literal escaped surfaces, Unicode word boundaries, longest-match overlap resolution and the alias policy that keeps
 * short ambiguous aliases exact-case or unmatched. Pure; never throws on a missing field.
 *
 * Cost: matchers are built once per registry object (about 150 ms for the full 467-entity registry) and cached;
 * scanning a debate takes about 50 ms on average and about 1 s at worst, so the UI calls the async variant
 * (`findEntityMentionsAsync`), which yields between chunks, and memoises the result by debate id and registry version.
 * The glossary overlap (a glossary entry of kind 'entity' carries entity_ref) is the renderer's job: the glossary card wins.
 */

import { buildAliasMatchers, scanAliases, type AliasMatcher } from '../entities/aliasScan.js';

/** The registry row this needs: the fields GET /api/entities returns. */
export interface EntityRegistryRow {
  id: string;
  name: string;
  aliases?: readonly string[] | null;
  /** Names or aliases matched exact-case (t/1920). */
  exact_case_aliases?: readonly string[] | null;
  entity_type?: string;
  status?: string;
}

export interface EntityMention {
  entityId: string;
  name: string;
  type: string;
  /** Transcript indexes (ascending, each once) of the turns that mention the entity. */
  turns: number[];
  /** Earliest transcript turn, or null when only the synthesis mentions it. */
  firstTurn: number | null;
  /** Mentions in the transcript and the synthesis together. */
  count: number;
  inSynthesis: boolean;
  /** Labels of the synthesis sections that mention it, in section order. */
  synthesisSections: string[];
}

export interface SynthesisText { section: string; text: string }

export interface EntityMentionOptions {
  /** Registry statuses in scope. Default ['approved']. */
  statuses?: readonly string[];
}

interface Unit { kind: 'turn' | 'synthesis'; index: number; label: string; text: string }

const cache = new WeakMap<readonly EntityRegistryRow[], Map<string, AliasMatcher[]>>();

/** The matchers for a registry and status scope, built once per registry object. */
export function entityMatchersFor(registry: readonly EntityRegistryRow[], statuses: readonly string[] = ['approved']): AliasMatcher[] {
  let byScope = cache.get(registry);
  if (!byScope) { byScope = new Map(); cache.set(registry, byScope); }
  const key = [...statuses].sort().join(',');
  let matchers = byScope.get(key);
  if (!matchers) {
    matchers = buildAliasMatchers(registry.map(r => ({ id: r.id, name: r.name, aliases: r.aliases ? [...r.aliases] : [], exact_case_aliases: r.exact_case_aliases, status: r.status })), { statuses });
    byScope.set(key, matchers);
  }
  return matchers;
}

/**
 * Keys whose values are not prose a reader sees: ids and refs (`claim_id`, `claim_ids`, `node_id`, `entry_id`, `ref`,
 * `refs`, ...) and the speaker or role keys. Matching by key shape, not by a list of today's ids, so a future id
 * field cannot be scanned (t/1721: argument-network claim refs such as 'C4' were credited as synthesis mentions).
 */
const NON_PROSE_KEY = /(^|_)(ids?|refs?)$|^(pover|povers|speakers|claimant)$/i;
/** Structures that are data for other views, not synthesis prose: the argument map and the taxonomy coverage list. */
const NON_PROSE_STRUCTURE = new Set(['argument_map', 'argument_network', 'taxonomy_coverage']);

/**
 * The prose of a synthesis object as labelled sections: every string field except ids, refs and the structures
 * above, labelled by its path (for example `where_it_landed`, `areas_of_disagreement[2].point`). Accepts the
 * synthesis as a string, an array of sections or any JSON object, so a change in its shape does not break the Terms section.
 */
export function synthesisSections(synthesis: unknown): SynthesisText[] {
  const out: SynthesisText[] = [];
  const walk = (v: unknown, label: string, depth: number): void => {
    if (depth > 6) return;
    if (typeof v === 'string') { if (v.trim() !== '') out.push({ section: label || 'synthesis', text: v }); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${label}[${i}]`, depth + 1)); return; }
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (NON_PROSE_KEY.test(k) || NON_PROSE_STRUCTURE.has(k)) continue;
        walk(x, label ? `${label}.${k}` : k, depth + 1);
      }
    }
  };
  walk(synthesis, '', 0);
  return out;
}

function unitsOf(transcript: readonly { content?: unknown }[], synthesis: readonly SynthesisText[]): Unit[] {
  const units: Unit[] = [];
  transcript.forEach((e, i) => { const t = typeof e?.content === 'string' ? e.content : ''; if (t !== '') units.push({ kind: 'turn', index: i, label: '', text: t }); });
  synthesis.forEach((s, i) => { if (s.text !== '') units.push({ kind: 'synthesis', index: i, label: s.section, text: s.text }); });
  return units;
}

interface Acc { turns: Set<number>; sections: string[]; count: number }

function scanUnit(unit: Unit, matchers: readonly AliasMatcher[], acc: Map<string, Acc>): void {
  for (const hit of scanAliases(unit.text, matchers)) {
    let a = acc.get(hit.ref);
    if (!a) { a = { turns: new Set(), sections: [], count: 0 }; acc.set(hit.ref, a); }
    a.count++;
    if (unit.kind === 'turn') a.turns.add(unit.index);
    else if (!a.sections.includes(unit.label)) a.sections.push(unit.label);
  }
}

function finish(acc: Map<string, Acc>, registry: readonly EntityRegistryRow[]): EntityMention[] {
  const byId = new Map(registry.map(r => [r.id, r]));
  const out: EntityMention[] = [];
  for (const [id, a] of acc) {
    const row = byId.get(id);
    const turns = [...a.turns].sort((x, y) => x - y);
    out.push({ entityId: id, name: row?.name ?? id, type: row?.entity_type ?? 'unknown', turns, firstTurn: turns.length > 0 ? turns[0] : null, count: a.count, inSynthesis: a.sections.length > 0, synthesisSections: a.sections });
  }
  // Earliest first (transcript mentions before synthesis-only), then most mentioned, then name: a stable reading order.
  return out.sort((x, y) => (x.firstTurn ?? Infinity) - (y.firstTurn ?? Infinity) || y.count - x.count || x.name.localeCompare(y.name));
}

function prepare(synthesis: unknown, opts: EntityMentionOptions | undefined, registry: readonly EntityRegistryRow[]): { synth: SynthesisText[]; matchers: AliasMatcher[] } {
  return { synth: synthesisSections(synthesis), matchers: entityMatchersFor(registry, opts?.statuses) };
}

/** Synchronous version (tests, scripts, small debates). The UI uses {@link findEntityMentionsAsync}. */
export function findEntityMentions(transcript: readonly { content?: unknown }[], synthesis: unknown, registry: readonly EntityRegistryRow[], opts?: EntityMentionOptions): EntityMention[] {
  const { synth, matchers } = prepare(synthesis, opts, registry);
  const acc = new Map<string, Acc>();
  for (const u of unitsOf(transcript, synth)) scanUnit(u, matchers, acc);
  return finish(acc, registry);
}

export interface AsyncMentionOptions extends EntityMentionOptions {
  /** Units (turns or synthesis sections) scanned between yields. Default 4. */
  chunk?: number;
  /** Gives the UI a turn between chunks. Default: a macrotask (setTimeout 0). */
  yieldFn?: () => Promise<void>;
  /** Stop early (the debate changed or the view closed): the promise then resolves to []. */
  signal?: { aborted: boolean };
}

const macrotask = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 0); });

/** Same result as {@link findEntityMentions}, scanned in chunks with a yield between them so a 1 s worst case never blocks input. */
export async function findEntityMentionsAsync(transcript: readonly { content?: unknown }[], synthesis: unknown, registry: readonly EntityRegistryRow[], opts: AsyncMentionOptions = {}): Promise<EntityMention[]> {
  const { synth, matchers } = prepare(synthesis, opts, registry);
  const yieldFn = opts.yieldFn ?? macrotask;
  const chunk = Math.max(1, opts.chunk ?? 4);
  const acc = new Map<string, Acc>();
  const units = unitsOf(transcript, synth);
  for (let i = 0; i < units.length; i++) {
    if (opts.signal?.aborted) return [];
    scanUnit(units[i], matchers, acc);
    if ((i + 1) % chunk === 0 && i + 1 < units.length) await yieldFn();
  }
  return finish(acc, registry);
}
