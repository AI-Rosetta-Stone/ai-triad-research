// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/196 (Security p/102#112): structural projection of argument_network and topic for the community
// copy. Used by the debate branch of projectAllowedValue in community.ts.

import { log } from '../logger.js';
import { projectInjectionManifest, type PublishedOrStored } from './debatePublicAdditions.js';
import { GLOSSARY_PUBLIC_ENTRY_FIELDS, GLOSSARY_MAX_ENTRIES, validateDebateGlossary } from '../../../../lib/debate/debateGlossary.js';

/** Argument-network node keys the community renderer reads. Excluded as owner-only: embedding and
 *  attribution_embedding (384-dim vectors, as Crux.embedding), verification_evidence (no community reader),
 *  and the item text and source_doc_id inside evidence_graph (projectArgumentNode keeps scores, ids,
 *  relation and similarity only). Security p/238#15. */
const COMMUNITY_AN_NODE_KEYS: ReadonlySet<string> = new Set([
  'id', 'text', 'attribution_text_genus', 'canonical_proposition', 'speaker', 'source_entry_id',
  'taxonomy_refs', 'turn_number', 'extraction_confidence', 'base_strength', 'computed_strength',
  'scoring_method', 'bdi_sub_scores', 'bdi_confidence', 'bdi_category', 'specificity', 'steelman_of',
  'steelman_check', 'verification_status', 'evidence_graph',
  'claim_taxonomy_attribution', 'vocabulary_tags', 'political_salience', 'topic_relevance',
]);

/** Argument-network edge keys the community renderer reads. `warrant` is free text the renderer reads
 *  only in owner-side diagnostics and the synthesis prompt, so it is excluded (Security p/102#118). */
const COMMUNITY_AN_EDGE_KEYS: ReadonlySet<string> = new Set([
  'id', 'source', 'target', 'type', 'attack_type', 'scheme', 'weight', 'argumentation_scheme',
  'critical_questions_addressed', 'strength',
]);

/** Structural projection of one argument-network edge. */
function projectArgumentEdge(edge: unknown): Record<string, unknown> | undefined {
  if (!edge || typeof edge !== 'object') return undefined;
  return Object.fromEntries(Object.entries(edge as Record<string, unknown>).filter(([k]) => COMMUNITY_AN_EDGE_KEYS.has(k)));
}

/** Structural projection of one argument-network node. */
function projectArgumentNode(node: unknown): Record<string, unknown> | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const out = Object.fromEntries(Object.entries(node as Record<string, unknown>).filter(([k]) => COMMUNITY_AN_NODE_KEYS.has(k)));
  const graph = out.evidence_graph;
  if (graph && typeof graph === 'object') {
    const g = graph as Record<string, unknown>;
    out.evidence_graph = {
      computed_strength: g.computed_strength,
      qbaf_iterations: g.qbaf_iterations,
      evidence_items: Array.isArray(g.evidence_items)
        ? g.evidence_items
            .filter((i): i is Record<string, unknown> => !!i && typeof i === 'object')
            .map(i => ({ id: i.id, relation: i.relation, similarity: i.similarity }))
        : undefined,
    };
  }
  return out;
}

/** Structural projection of argument_network: nodes and edges are projected per item, and mutations
 *  are dropped. */
export function projectArgumentNetwork(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const an = value as Record<string, unknown>;
  return {
    nodes: Array.isArray(an.nodes)
      ? an.nodes.map(n => projectArgumentNode(n)).filter((n): n is Record<string, unknown> => n !== undefined)
      : [],
    edges: Array.isArray(an.edges)
      ? an.edges.map(e => projectArgumentEdge(e)).filter((e): e is Record<string, unknown> => e !== undefined)
      : [],
  };
}

/** Keys of a debate's `topic` object that are public (t/2150 follow-up, Security): an allowlist, so a key added to the stored topic later
 *  (a model id such as `title_model`, owner-only `background`) stays private until it is named here deliberately. */
const TOPIC_PUBLIC_KEYS: ReadonlySet<string> = new Set(['original', 'refined', 'final', 'title', 'description', 'title_provenance', 'scope', 'clauses']);

/** topic is an object ({original, final, background, title, ...}) or a plain string; only the object form is projected. */
export function projectTopic(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([k]) => TOPIC_PUBLIC_KEYS.has(k)));
}

const ROUND_TITLE_MAX_CHARS = 60;
const ROUND_TITLES_MAX_ITEMS = 100;
const ROUND_TITLE_ENTRY_ID = /^[A-Za-z0-9._:-]{1,80}$/;

interface RoundTitleItem { entry_id: string; round: number; title: string }

function projectRoundTitleItem(it: unknown): RoundTitleItem | undefined {
  if (!it || typeof it !== 'object' || Array.isArray(it)) return undefined;
  const { entry_id, round, title } = it as Record<string, unknown>;
  if (typeof entry_id !== 'string' || !ROUND_TITLE_ENTRY_ID.test(entry_id)) return undefined;
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1 || round > 999) return undefined;
  if (typeof title !== 'string') return undefined;
  const clean = title.replace(/\s+/g, ' ').trim().slice(0, ROUND_TITLE_MAX_CHARS).trim();
  return clean === '' ? undefined : { entry_id, round, title: clean };
}

/** t/2291: the public `round_titles`, an allowlist at each level: `{ items: [{ entry_id, round, title }] }` and nothing else. `model` (a model id, which no public
 *  debate item carries, Security t/1832#8), `generated_at` and every other key are dropped; `round_titles_attempt` is not allowlisted at all. An item with a bad
 *  entry id, round or title is dropped whole; a value with no usable item is omitted (undefined), so the page shows its plain "Round N". Titles are plain text, cut at 60. */
export function projectRoundTitles(value: unknown): { items: RoundTitleItem[] } | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const items = (value as { items?: unknown }).items;
  if (!Array.isArray(items)) return undefined;
  const out = items.slice(0, ROUND_TITLES_MAX_ITEMS).map(projectRoundTitleItem).filter((i): i is RoundTitleItem => i !== undefined);
  return out.length > 0 ? { items: out } : undefined;
}

export { CHAT_TITLE_KEYS, projectChatTitleValue, chatShortTitleFields, opEdListingTitleFields, applyRenameField, mayOverwriteShortTitle } from './chatShortTitle.js'; // t/2539: community.ts imports its projections from this one module

const CONTEXT_SUMMARY_TIERS: ReadonlySet<string> = new Set(['recent', 'medium', 'distant']);

/** Structural projection of context_summaries (t/918, Security ruling t/917#3): exactly
 *  { up_to_entry_id, summary, tier } per entry. Any other key is dropped, and an entry whose
 *  up_to_entry_id or summary is not a string is dropped; a tier that is not recent, medium or distant is
 *  omitted. A summary restates transcript and argument_network text that is already public in the item.
 *  If the summaries' build ever takes a non-published input (source_content, prompt_config, diagnostics,
 *  model ids) that ruling lapses and Security re-reviews. */
export function projectContextSummaries(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: Record<string, unknown>[] = [];
  for (const e of value) {
    if (!e || typeof e !== 'object') continue;
    const r = e as Record<string, unknown>;
    if (typeof r.up_to_entry_id !== 'string' || typeof r.summary !== 'string') continue;
    const item: Record<string, unknown> = { up_to_entry_id: r.up_to_entry_id, summary: r.summary };
    if (typeof r.tier === 'string' && CONTEXT_SUMMARY_TIERS.has(r.tier)) item.tier = r.tier;
    out.push(item);
  }
  return out;
}

/** Entry-level metadata keys that the community renderer reads (StatementCard, ClarificationPanel,
 *  DebateWorkspace). Anything else in metadata (moderator_trace, key_assumptions, and every engine key with no
 *  reader) is owner-only (t/196#25 item 3). `round` and `injection_manifest` are added below (t/1832). `synthesis` is kept through
 *  projectSynthesis below (t/940, Security ruling t/939#3). */
const COMMUNITY_TRANSCRIPT_METADATA_KEYS: ReadonlySet<string> = new Set([
  'policy_refs', 'probing_questions', 'fact_check', 'qbaf_net_delta', 'turn_symbols',
  'vocabulary_resolutions', 'questions',
]);

/** Top-level keys of a concluding entry's `metadata.synthesis` that the community reader (buildSynthesisView,
 *  the brief) reads. Fixed by name. `taxonomy_proposals` and `taxonomy_modifications` have no reader and may
 *  name nodes not yet public, so they are excluded (Security t/939#3). */
const COMMUNITY_SYNTHESIS_KEYS: ReadonlySet<string> = new Set([
  'areas_of_agreement', 'areas_of_disagreement', 'cruxes', 'unresolved_questions', 'unresolved_question_themes',
  'argument_map', 'preferences', 'policy_implications', 'topic_resolution', 'taxonomy_coverage',
  'unreadable_lists', 'degraded', 'degraded_phases',
]);
/** Keys that are never published at any depth inside the synthesis, whatever the model wrote. */
const SYNTHESIS_DEEP_DENY: ReadonlySet<string> = new Set([
  'prompt', 'raw_prompt', 'raw_response', 'model', 'diagnostics', 'source_content', 'source_ref', 'prompt_config', 'moderator_trace', '__proto__', // __proto__ would set the copy's prototype instead of creating a key (SO p/252#134)
]);
const SYNTHESIS_MAX_DEPTH = 8;
export const SYNTHESIS_MAX_BYTES = 256 * 1024;

/** Plain JSON copy: strings, finite numbers, booleans, null, arrays and plain objects only; deny-listed keys
 *  dropped at every depth; anything deeper than the bound, and any non-JSON value, dropped. */
function plainJson(v: unknown, depth: number): unknown {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (depth >= SYNTHESIS_MAX_DEPTH) return undefined;
  if (Array.isArray(v)) return v.map(x => plainJson(x, depth + 1)).filter(x => x !== undefined);
  if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (SYNTHESIS_DEEP_DENY.has(k)) continue;
      const c = plainJson(x, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

/** t/2653 (TL p/77#461, the t/2615 pattern): the public `unresolved_question_disagreement_ids`, the link from each Open question to its dispute, as a parallel array of
 *  short plain ids and nothing else. An id is the `id` of an `areas_of_disagreement` item, which is already public in the same synthesis ('d1', 'd2', ...). Each entry is a string
 *  of at most 40 characters from [A-Za-z0-9._:-] that equals the id of an item in the SAME published `areas_of_disagreement` (kept as it is, the position is the link) or '' (no link);
 *  anything else becomes '' so the array stays parallel to `unresolved_questions`. At most 200 entries are kept, and never more than there are questions. The key is omitted when the value is not an array or no entry links to a dispute.
 *  Exported: a re-projection of the published debates (t/2653) calls this same function. */
export const QUESTION_DISPUTE_IDS_MAX = 200;
export const QUESTION_DISPUTE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,40}$/;
export function projectQuestionDisputeIds(value: unknown, published: ReadonlySet<string>, questionCount: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.slice(0, Math.min(QUESTION_DISPUTE_IDS_MAX, questionCount))
    .map(id => (typeof id === 'string' && QUESTION_DISPUTE_ID_PATTERN.test(id) && published.has(id) ? id : ''));
  return out.some(id => id !== '') ? out : undefined;
}

/** The ids of the items of a PUBLISHED `areas_of_disagreement` (the projected list, so only what is public): the only ids a question link may name (Security t/2653#3 cond. 2). */
function publishedDisputeIds(areas: unknown): Set<string> {
  const ids = new Set<string>();
  if (Array.isArray(areas)) for (const a of areas) if (a && typeof a === 'object' && typeof (a as Record<string, unknown>).id === 'string') ids.add((a as Record<string, string>).id);
  return ids;
}

/** Structural projection of `metadata.synthesis` (t/940, Security ruling t/939#3): only the fixed key set, as
 *  plain JSON, deny-listed keys removed at any depth, and the whole object omitted if it exceeds the size cap.
 *  The synthesis restates material already public in the item (its `content` can be this object as JSON). If its
 *  build ever takes a non-published input (source_content, prompt_config, diagnostics, model ids), that ruling
 *  lapses and Security re-reviews. */
export function projectSynthesis(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'unresolved_question_disagreement_ids') continue; // t/2653: built below from what is published, never a pass-through
    if (!COMMUNITY_SYNTHESIS_KEYS.has(k)) continue;
    const c = plainJson(v, 1);
    if (c !== undefined) out[k] = c;
  }
  const rec = value as Record<string, unknown>;
  const questionCount = Array.isArray(rec.unresolved_questions) ? rec.unresolved_questions.length : 0;
  const links = projectQuestionDisputeIds(rec.unresolved_question_disagreement_ids, publishedDisputeIds(out.areas_of_disagreement), questionCount); // t/2653
  if (links !== undefined) out.unresolved_question_disagreement_ids = links;
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > SYNTHESIS_MAX_BYTES) return undefined;
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** t/3259: `policy_implications[].positions` (each camp's side on a policy) was right in only 24 of 78 checked, so it is left out of a served debate.
 *  Applied when serving, so debates already stored are covered. Returns a copy; anything without positions is returned as given. */
export function withoutPolicyPositions<T>(synthesis: T): T {
  if (!isRecord(synthesis)) return synthesis;
  const list: unknown = synthesis.policy_implications;
  if (!Array.isArray(list) || !list.some(p => isRecord(p) && 'positions' in p)) return synthesis;
  return { ...synthesis, policy_implications: list.map(p => (isRecord(p) ? Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'positions')) : p)) };
}

/** An entry's `content` can be the synthesis object as JSON (older concluding entries), which carries the same positions. */
function contentWithoutPolicyPositions(content: unknown): unknown {
  if (typeof content !== 'string' || !content.trimStart().startsWith('{') || !content.includes('"policy_implications"')) return content;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    log.server.warn({ err: (err as Error).name }, 'Community debate entry names policy_implications but is not JSON; served as stored (t/3259)');
    return content;
  }
  const stripped = withoutPolicyPositions(parsed);
  return stripped === parsed ? content : JSON.stringify(stripped);
}

/** t/3259: a debate's transcript with policy positions left out of every entry's `metadata.synthesis` and JSON `content`. */
export function withoutTranscriptPolicyPositions(transcript: unknown): unknown {
  if (!Array.isArray(transcript)) return transcript;
  return transcript.map((entry: unknown) => {
    if (!isRecord(entry)) return entry;
    const content = contentWithoutPolicyPositions(entry.content);
    const meta = isRecord(entry.metadata) ? entry.metadata : undefined;
    const synthesis = withoutPolicyPositions(meta?.synthesis);
    if (content === entry.content && synthesis === meta?.synthesis) return entry;
    return { ...entry, content, ...(meta ? { metadata: { ...meta, ...(synthesis !== undefined ? { synthesis } : {}) } } : {}) };
  });
}

/** t/2617 (t/2615 step 1, Security's field list t/2615#8): the public `metadata.my_claims`, an entry's claim sketches, as `{ claim }[]` and nothing else.
 *  `targets` (argument-network and document claim ids), `steelman_of`, `relationship`, and every other key are never copied: each claim is built fresh, naming the one
 *  key it takes. A claim is a plain object with a non-empty string `claim`, whitespace-collapsed and cut at MY_CLAIM_MAX_CHARS; any other entry is dropped, not coerced.
 *  At most MY_CLAIMS_MAX entries are kept (the first ones). The key is omitted (undefined) when the value is not an array or no claim survives.
 *  Exported: the re-projection of the published debates (ServerStorage, t/2615 step 2) calls this same function. */
export const MY_CLAIMS_MAX = 20; // measured max is 17 on one statement, 21 statements have more than 12 (Comp-Linguist, p/181#3)
export const MY_CLAIM_MAX_CHARS = 600;
/** `text` cut to at most `max` UTF-16 units without ending on half of a surrogate pair (a lone high surrogate at the cut is dropped; Security p/238#172). */
function cutAtCharBoundary(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
export function projectMyClaims(value: unknown): { claim: string }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: { claim: string }[] = [];
  for (const item of value) {
    if (out.length >= MY_CLAIMS_MAX) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = (item as Record<string, unknown>).claim;
    if (typeof raw !== 'string') continue;
    const claim = cutAtCharBoundary(raw.replace(/\s+/g, ' ').trim(), MY_CLAIM_MAX_CHARS).trim();
    if (claim !== '') out.push({ claim });
  }
  return out.length > 0 ? out : undefined;
}

/** An entry's `metadata` narrowed to what a community viewer may see (t/196#25 item 3; t/940). */
export function narrowTranscriptMetadata(meta: Record<string, unknown> | undefined, published?: PublishedOrStored): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const out = Object.fromEntries(Object.entries(meta).filter(([k]) => COMMUNITY_TRANSCRIPT_METADATA_KEYS.has(k)));
  if (typeof meta.round === 'number' && Number.isFinite(meta.round)) out.round = meta.round; // t/1832: a finite number only
  const manifest = projectInjectionManifest(meta.injection_manifest, published); // t/1832, Security t/1832#8: nested allowlist, published ids only
  if (manifest !== undefined) out.injection_manifest = manifest;
  const myClaims = projectMyClaims(meta.my_claims); // t/2617: its own projection, never a pass-through
  if (myClaims !== undefined) out.my_claims = myClaims;
  const synthesis = projectSynthesis(meta.synthesis);
  if (synthesis !== undefined) out.synthesis = synthesis;
  return out;
}

/** Entry fields served publicly: the shared list in lib/debate/debateGlossary.ts (HLD t/1524 §4a, SO t/1526#2 condition 1).
 *  `approved_by` is an admin stable id and is not in it; `suppressed`, `model` and `prompt_version` have no public reader. */
const COMMUNITY_GLOSSARY_ENTRY_KEYS: ReadonlySet<string> = new Set<string>(GLOSSARY_PUBLIC_ENTRY_FIELDS);

/** One glossary entry narrowed to the public keys, as plain JSON. An entry without a string `id` and `term` is dropped. */
function projectGlossaryEntry(e: unknown): Record<string, unknown> | undefined {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return undefined;
  const r = e as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.term !== 'string') return undefined;
  if (r.suppressed === true) return undefined; // a suppressed entry is hidden from readers
  const out: Record<string, unknown> = {};
  for (const k of COMMUNITY_GLOSSARY_ENTRY_KEYS) {
    if (!Object.hasOwn(r, k)) continue;
    const c = plainJson(r[k], 2);
    if (c !== undefined) out[k] = c;
  }
  return out;
}

/** Structural projection of a glossary entry list (the generated `session.glossary` and the admin file's entries):
 *  the allowlisted entry keys only, suppressed entries dropped, bounded in count. Anything that is not an array
 *  yields undefined. */
export function projectGlossaryEntries(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, GLOSSARY_MAX_ENTRIES).map(projectGlossaryEntry).filter((e): e is Record<string, unknown> => e !== undefined);
}

/** `session.glossary` (generated layer) as the community copy carries it. The whole object must pass the shared validator
 *  (lib/debate/debateGlossary.ts: plain-text definitions with no URLs, bounds, ids): a submission is user-supplied and an admin
 *  approves the debate without seeing the glossary, so an invalid one is dropped whole with a WARN, never published partially
 *  (SO finding A, TL t/1534). The output keeps schema_version and debate_id (so the stored copy re-validates on read) and `entries` narrowed to the public keys; no file-level audit keys. */
export function projectSessionGlossary(value: unknown): { schema_version: 1; debate_id: string; entries: Record<string, unknown>[] } | undefined {
  if (value === undefined || value === null) return undefined;
  const checked = validateDebateGlossary(value);
  if (!checked.ok) {
    const id = (value as { debate_id?: unknown } | null)?.debate_id;
    log.server.warn(
      { debateId: typeof id === 'string' ? id : undefined, reason: checked.issues.slice(0, 3).map(i => `${i.field}: ${i.message}`) },
      'Community submission glossary failed validation; dropped, not published (t/1534)',
    );
    return undefined;
  }
  const entries = projectGlossaryEntries(checked.glossary.entries);
  return entries ? { schema_version: 1, debate_id: checked.glossary.debate_id, entries } : undefined;
}

/** Per-key value projection for the debate keys that need one beyond the common ones (keeps projectAllowedValue small). */
export function projectDebateExtraKey(key: 'context_summaries' | 'glossary', value: unknown): unknown {
  return key === 'glossary' ? projectSessionGlossary(value) : projectContextSummaries(value);
}
