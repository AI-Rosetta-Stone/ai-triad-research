// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Step 7.2 of claim-extraction spec r5 (t/1272, W8): the relation judge. One call with one taxonomy node and up to 20 numbered
 * claims with their evidence; the model lists only the claims that are not `unrelated`.
 *
 * The prompt is the frozen spec text (research/comp-linguist/docs/claim-extraction-spec-r5.md, Appendix A, 'Relation judge'),
 * copied verbatim and hashed; the hash is part of the cache key. The reply format is Comp-Linguist's (t/1272, p/183#182):
 * `{"relations":[{"n":<claim number>,"relation":"direct_support|direct_opposition|indirect","why":"<=15 words"}]}`; a claim not
 * listed is `unrelated`. An unparsable reply, or a number out of range, is logged and retried once, never guessed.
 *
 * D-64: no support/dispute label ships. `direct_support` and `direct_opposition` are stored, and SERVED as `mentions`
 * (see {@link servedRelation}); the stance research is t/1479.
 */

import { createHash } from 'node:crypto';
import { ActionableError } from '../errors.js';
import type { EvidenceItem } from '../../extraction/claimJudge.js';

export const RELATIONS = ['direct_support', 'direct_opposition', 'indirect', 'unrelated'] as const;
export type Relation = (typeof RELATIONS)[number];
export const MAX_WHY_WORDS = 15;

/** The spec's relation-judge text, verbatim (Appendix A, rev 4). Do not edit: a changed word is a changed prompt and misses the cache. */
export const RELATION_SYSTEM_PROMPT = [
  'You receive one taxonomy node (definition, includes, excludes) and numbered claims with their evidence.',
  'For each claim give its relation to the node: `direct_support` (the claim, as stated, is a reason to hold the node), `direct_opposition` (as stated, a reason against it), `indirect` (relevant only through an inference the document does not make), or `unrelated`.',
  'Sharing a topic is not a relation. A claim that falls under the node\'s excludes is `unrelated`.',
  'Return only the claims that are not `unrelated`, each with the claim words and node words that decide it, at most 15 words.',
].join(' ');

/** The reply format (Comp-Linguist's, to be recorded as a spec amendment). */
export const RELATION_FORMAT_SUFFIX = [
  '',
  'Respond ONLY with a JSON object (no markdown, no code fences):',
  '{"relations":[{"n":<claim number as shown>,"relation":"direct_support|direct_opposition|indirect","why":"<=15 words"}]}',
  'A claim you do not list is unrelated.',
].join('\n');

export const RELATION_PROMPT = RELATION_SYSTEM_PROMPT + RELATION_FORMAT_SUFFIX;
export const RELATION_PROMPT_HASH = createHash('sha256').update(RELATION_PROMPT).digest('hex');

export interface RelationNode {
  id: string;
  label: string;
  definition: string;
  includes?: string | readonly string[];
  excludes?: string | readonly string[];
}

export interface RelationClaim {
  proposition: string;
  evidence: readonly EvidenceItem[];
}

export interface RelationRequest { model: string; system: string; user: string }
/** Returns the model's raw text. Throwing counts as a failed call. */
export type RelationCall = (req: RelationRequest) => Promise<string>;

export interface RelationResult {
  /** 0-based position in the claims passed in. */
  index: number;
  relation: Relation;
  /** The model's reason; '' for an unlisted (unrelated) claim. */
  why: string;
}

export interface RelationDeps {
  model: string;
  call: RelationCall;
  /** Where WARN lines go (default console.warn). */
  warn?: (line: string) => void;
  /** Called once for each re-call made after an unusable first reply (CL t/1272, p/183#186: counted and costed). */
  onRecall?: () => void;
}

const asList = (v: string | readonly string[] | undefined): string => (v === undefined ? '' : typeof v === 'string' ? v : v.join('; ')).trim();

/** The user message: the node (definition, includes, excludes) and the claims numbered from 1, each with its evidence. */
export function buildRelationMessage(node: RelationNode, claims: readonly RelationClaim[]): string {
  const lines = [`NODE: ${node.label}`, `Definition: ${node.definition}`, `Includes: ${asList(node.includes) || '(none stated)'}`, `Excludes: ${asList(node.excludes) || '(none stated)'}`, '', 'CLAIMS:'];
  claims.forEach((c, i) => {
    lines.push(`${i + 1}. ${c.proposition}`);
    for (const e of c.evidence) lines.push(`   evidence [${e.id}]${e.referent ? ' (referent_context)' : ''}: ${e.text}`);
  });
  return lines.join('\n');
}

export type ParsedRelations = { ok: true; relations: Map<number, { relation: Relation; why: string }> } | { ok: false; problem: string };

/**
 * Strict parse of the reply. Claim numbers are 1-based as shown in the prompt. A listed `unrelated` is accepted (it is what
 * an unlisted claim is). Anything else wrong (no list, a number out of range or not an integer, a repeated number, an unknown
 * relation word) is a problem, not a guess.
 */
export function parseRelations(raw: string, count: number): ParsedRelations {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return { ok: false, problem: 'the reply is not JSON' }; }
  const list = (parsed as { relations?: unknown } | null)?.relations;
  if (!Array.isArray(list)) return { ok: false, problem: 'the reply has no "relations" list' };
  const out = new Map<number, { relation: Relation; why: string }>();
  for (const item of list) {
    const r = (item ?? {}) as { n?: unknown; relation?: unknown; why?: unknown };
    if (typeof r.n !== 'number' || !Number.isInteger(r.n) || r.n < 1 || r.n > count) return { ok: false, problem: `claim number ${JSON.stringify(r.n)} is not an integer from 1 to ${count}` };
    if (typeof r.relation !== 'string' || !(RELATIONS as readonly string[]).includes(r.relation)) return { ok: false, problem: `claim ${r.n}: unknown relation ${JSON.stringify(r.relation)}` };
    if (out.has(r.n)) return { ok: false, problem: `claim ${r.n} is listed twice` };
    out.set(r.n, { relation: r.relation as Relation, why: typeof r.why === 'string' ? r.why.trim() : '' });
  }
  return { ok: true, relations: out };
}

/**
 * Judge the relation of every claim to the node. One call; one retry when the reply cannot be used; a second failure throws.
 * The result has one entry per claim, in the order given; the node id is the caller's and appears nowhere in the reply.
 */
export async function judgeRelations(node: RelationNode, claims: readonly RelationClaim[], deps: RelationDeps): Promise<RelationResult[]> {
  if (claims.length === 0) return [];
  const warn = deps.warn ?? ((line: string) => console.warn(line));
  const req: RelationRequest = { model: deps.model, system: RELATION_PROMPT, user: buildRelationMessage(node, claims) };
  let problem = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt === 2) deps.onRecall?.();
    let raw: string;
    try { raw = await deps.call(req); } catch (err) { problem = `the call failed: ${String(err)}`; warn(`Relation judge ${node.id} attempt ${attempt}: ${problem}`); continue; }
    const parsed = parseRelations(raw, claims.length);
    if (parsed.ok) {
      return claims.map((_, i) => {
        const hit = parsed.relations.get(i + 1);
        return { index: i, relation: hit?.relation ?? 'unrelated', why: hit?.why ?? '' };
      });
    }
    problem = parsed.problem;
    warn(`Relation judge ${node.id} attempt ${attempt}: ${problem} (reply head: ${raw.slice(0, 120).replace(/\s+/g, ' ')})`);
  }
  throw new ActionableError({
    goal: `Judge the relation of ${claims.length} claims to node ${node.id}`,
    problem: `The relation judge gave no usable reply twice: ${problem}`,
    location: 'claimMapping/relation.judgeRelations',
    nextSteps: ['Nothing is cached for this node; the next debate that needs it asks again', 'If it repeats, read the WARN lines for the reply head and check the prompt format with Comp-Linguist'],
  });
}

/** What a debater or reader is shown for a stored relation (D-64: no stance label ships). null means not shown. */
export function servedRelation(relation: Relation): 'mentions' | null {
  return relation === 'direct_support' || relation === 'direct_opposition' ? 'mentions' : null;
}
