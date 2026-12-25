// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/348: the chat turn's taxonomy block. Relevance-selects per turn through the shared
// fetchRelevantNodes (one AN claim vector = the chat query, sourceType 'chat', no score floor, full
// pool), applies the 12-node BDI cap and the 4-situation cap, takes each node's statement from
// chatSyntheticStatements (skip-and-backfill), and formats through formatTaxonomyContext with
// statementFor. Never falls back to the whole taxonomy. Pure: bridge calls are injected.

import type { PovNode, SituationNode } from '../../../../lib/debate/taxonomyTypes';
import type { TagSelection } from '@lib/debate/types/session';
import { applyTagSelection } from '@lib/debate/relevanceSelection';
import { formatTaxonomyContext } from './taxonomyContext';
import type { FormatContextConfig } from './taxonomyContext';
import type { TaxonomyContext } from './taxonomyContext';
import {
  selectChatCandidates, resolveChatNodes, CHAT_NODE_CAP, CHAT_SITUATION_CAP,
  CHAT_BDI_CATEGORIES, type ChatStatement, type ScoredChatNode,
} from './chatTaxonomyCap';
import { selectChatSituations, CHAT_SITUATION_PRIMARY, type ScoredChatSituation } from './chatTaxonomySituations';
import { chatSkipWarnings, buildChatTurnTrace, type ChatTurnTrace } from './chatTaxonomyTrace';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

const QUERY_TRIM = 1000;
/** Above any POV's size, so relevance returns the whole pool (t/348, CL condition 2). */
/** The relevant-nodes route accepts maxTotal 1..500 and minPerCategory 1..10 (t/424, relevantNodes.ts). The largest
 *  POV camp has 385 nodes, so 500 covers the whole POV; Scope is applied after the call. */
const ALL_POV_NODES = 500;

/** Shown at the top of the block when any line uses its label (not a statement), so the raw prompt makes the degraded turn visible. */
export const CHAT_LABEL_ONLY_NOTE = 'Note: statements were not available for some of these nodes in this turn, so their lines show the label only.';
/** The web statement route takes at most this many ids per request (t/348, CL p/166#39). */
const CHAT_STATEMENT_BATCH = 12;

/** Pool order by score, boosted first, then id: the order a backfill takes nodes in. */
function poolByScore(pool: ScoredChatNode[], boostIds: ReadonlySet<string>): ScoredChatNode[] {
  return [...pool].sort((a, b) => {
    const boostA = boostIds.has(a.nodeId) ? 1 : 0;
    const boostB = boostIds.has(b.nodeId) ? 1 : 0;
    if (boostA !== boostB) return boostB - boostA;
    if (a.score !== b.score) return b.score - a.score;
    return a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;
  });
}

export interface ChatTurnQuery {
  topic: string;
  /** The POVer's previous turn text (selection query only). */
  previousPoverText: string;
  /** The chat's last user message (selection query, and the statement match per t/348#4 rule 1). */
  lastUserMessage: string;
}

/** The subset of the relevance result this module reads. */
export interface ChatRelevantResult {
  povNodes: { nodeId: string; score: number }[];
  situationNodes: { nodeId: string; score: number }[];
}

export interface ChatTurnDeps {
  computeQueryVector: (text: string) => Promise<{ vector: number[] }>;
  fetchRelevantNodes: (payload: {
    pov: string;
    topic: string;
    recentTranscript: string;
    threshold: number;
    minPerCategory: number;
    maxTotal: number;
    session: { anClaimEmbeddings: { id: string; vector: number[] }[]; sourceType: string };
  }) => Promise<ChatRelevantResult>;
  chatSyntheticStatements: (payload: {
    pov: 'accelerationist' | 'safetyist' | 'skeptic';
    queryText: string;
    nodeIds: string[];
  }) => Promise<Record<string, ChatStatement | null>>;
  /** Records a skip WARN (the caller routes it to the flight recorder). */
  warn: (message: string) => void;
}

export interface ChatTurnInput {
  /** False for an anonymous session: the statement route is refused for it in advance (403), so it is not called and
   *  the label fallback is used (TL p/10#250). Defaults to true. */
  statementsAvailable?: boolean;
  pov: 'accelerationist' | 'safetyist' | 'skeptic';
  /** The POV's nodes after Scope narrowing (getTaxonomyContext). The pool never leaves this set. */
  ctx: TaxonomyContext;
  /** The open topic's camps: whose readings of a situation the debater is shown besides their own (t/3338). */
  camps: FormatContextConfig['camps'];
  tagSelection?: TagSelection;
  query: ChatTurnQuery;
}

export interface ChatTurnResult {
  block: string;
  trace: ChatTurnTrace;
  /** True when relevance selection was unavailable and the deterministic fallback was used. */
  usedFallback: boolean;
}

function trimQuery(text: string): string {
  return text.trim().slice(0, QUERY_TRIM);
}

/** Deterministic fallback pool (t/348#7): file order, so the first 4 per BDI category are picked. */
function filePoolScores(nodes: PovNode[]): ScoredChatNode[] {
  return nodes
    .filter(n => (CHAT_BDI_CATEGORIES as readonly string[]).includes(n.category))
    .map((n, i) => ({ nodeId: n.id, category: n.category, score: -i }));
}

interface StatementRoundInput {
  pov: 'accelerationist' | 'safetyist' | 'skeptic';
  povById: Map<string, PovNode>;
  deps: ChatTurnDeps;
  statementQuery: string;
  pool: ScoredChatNode[];
  candidates: string[];
  boostIds: ReadonlySet<string>;
  statementsAvailable: boolean;
}

interface StatementResolution {
  kept: { nodeId: string; statement: string; index: number }[];
  skipped: string[];
  /** The kept nodes whose line uses the label, because they had no usable statement. */
  labelOnly: string[];
}

/** Statements for the candidates, fetched in rounds of at most CHAT_STATEMENT_BATCH ids, the candidates first and then the
 *  next pool nodes in pool order, only as many as a backfill needs. When the route cannot be used (an anonymous session,
 *  or a failed round), only the candidates that still have no usable statement take their label (a stated fallback, never
 *  description). Statements already fetched are kept. A WARN is recorded for an unexpected failure only (TL p/10#250). */
async function resolveStatements(input: StatementRoundInput): Promise<StatementResolution> {
  const { pov, povById, deps, statementQuery, pool, candidates, boostIds, statementsAvailable } = input;
  const order = [...candidates, ...poolByScore(pool, boostIds).map(n => n.nodeId).filter(id => !candidates.includes(id))];
  const statements: Record<string, ChatStatement | null> = {};
  const hasUsable = (id: string): boolean => Boolean(statements[id]?.text);
  const withLabels = (): StatementResolution => {
    const labelOnly = candidates.filter(id => !hasUsable(id));
    const merged: Record<string, ChatStatement | null> = { ...statements };
    for (const id of labelOnly) merged[id] = { text: povById.get(id)?.label ?? id, index: 0 };
    const resolved = resolveChatNodes(pool, candidates, merged, boostIds);
    return { kept: resolved.kept, skipped: resolved.skipped, labelOnly: resolved.kept.map(k => k.nodeId).filter(id => labelOnly.includes(id)) };
  };
  if (!statementsAvailable) return withLabels();

  let next = 0;
  let resolved = resolveChatNodes(pool, candidates, statements, boostIds);
  while (next < order.length && resolved.kept.length < candidates.length) {
    const batch = order.slice(next, next + CHAT_STATEMENT_BATCH);
    next += batch.length;
    try {
      Object.assign(statements, await deps.chatSyntheticStatements({ pov, queryText: statementQuery, nodeIds: batch }));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'chat-store', level: 'warn',
        message: `chat-taxonomy: reason=statements-unavailable pov=${pov} (${err instanceof Error ? err.message : String(err)}); candidates without a statement shown with labels only`,
      });
      return withLabels();
    }
    resolved = resolveChatNodes(pool, candidates, statements, boostIds);
  }
  return { kept: resolved.kept, skipped: resolved.skipped, labelOnly: [] };
}

export async function buildChatTaxonomyTurn(input: ChatTurnInput, deps: ChatTurnDeps): Promise<ChatTurnResult> {
  const { pov, ctx, tagSelection, query } = input;
  const povById = new Map(ctx.povNodes.map(n => [n.id, n]));
  const situationById = new Map(ctx.situationNodes.map(n => [n.id, n]));
  const boostIds = new Set<string>(
    tagSelection?.mode === 'prioritize' ? applyTagSelection(ctx.povNodes, tagSelection).boostIds : [],
  );

  // 1. Relevance pool and situation pool. Scope is already applied: only ids in ctx.povNodes survive.
  let usedFallback = false;
  let pool: ScoredChatNode[];
  let situationScores: ScoredChatSituation[];
  const selectionQuery = [query.topic, query.lastUserMessage, query.previousPoverText]
    .map(trimQuery).filter(Boolean).join('\n');
  try {
    const { vector } = await deps.computeQueryVector(selectionQuery);
    const result = await deps.fetchRelevantNodes({
      pov,
      topic: query.topic,
      recentTranscript: selectionQuery,
      threshold: 0,
      minPerCategory: 1,
      // The server does not know Scope, so the cap must cover the whole POV; Scope is applied below.
      maxTotal: ALL_POV_NODES,
      session: { anClaimEmbeddings: [{ id: 'chat-query', vector }], sourceType: 'chat' },
    });
    pool = result.povNodes
      .filter(s => povById.has(s.nodeId))
      .map(s => ({ nodeId: s.nodeId, category: povById.get(s.nodeId)!.category, score: s.score }))
      .filter(n => (CHAT_BDI_CATEGORIES as readonly string[]).includes(n.category));
    situationScores = result.situationNodes
      .filter(s => situationById.has(s.nodeId))
      .map(s => ({ nodeId: s.nodeId, score: s.score }));
  } catch (err) {
    usedFallback = true;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'chat-store', level: 'warn',
      message: `chat-taxonomy: reason=relevance-unavailable pov=${pov} (${err instanceof Error ? err.message : String(err)}); using deterministic fallback`,
    });
    pool = filePoolScores(ctx.povNodes);
    situationScores = ctx.situationNodes.map((n, i) => ({ nodeId: n.id, score: -i }));
  }

  // 2. BDI cap: 12 nodes, top 2 per category reserved, Prioritize boosts first.
  const candidates = selectChatCandidates(pool, boostIds, CHAT_NODE_CAP);

  // 3. Statements, in rounds of at most CHAT_STATEMENT_BATCH ids (t/348#8, CL p/166#39).
  const { kept, skipped, labelOnly } = await resolveStatements({
    pov, povById, deps, statementQuery: trimQuery(query.lastUserMessage || query.topic), pool, candidates, boostIds,
    statementsAvailable: input.statementsAvailable !== false,
  });
  for (const warning of chatSkipWarnings(pov, skipped)) deps.warn(warning);

  // 4. Situation cap: 4 by score, the top 2 injected in full.
  const situationSlots = selectChatSituations(situationScores, new Set(), CHAT_SITUATION_CAP);
  const situationNodes: SituationNode[] = situationSlots
    .map(slot => situationById.get(slot.nodeId))
    .filter((n): n is SituationNode => n !== undefined);

  // 5. Format. statementFor supplies each kept node's statement; a node not kept is not in povNodes.
  const statementText = new Map(kept.map(k => [k.nodeId, k.statement]));
  const keptNodes = kept.map(k => povById.get(k.nodeId)).filter((n): n is PovNode => n !== undefined);
  const block = formatTaxonomyContext(
    { povNodes: keptNodes, situationNodes },
    pov,
    undefined,
    {
      maxNodes: CHAT_NODE_CAP,
      camps: input.camps,
      maxDesires: 9999,
      sitPrimary: CHAT_SITUATION_PRIMARY,
      statementFor: (id: string) => statementText.get(id),
      ...(tagSelection?.mode === 'prioritize' ? { tagSelection: { taggedIds: boostIds, mode: 'prioritize' as const } } : {}),
    },
  );

  return {
    block: labelOnly.length > 0 ? `${CHAT_LABEL_ONLY_NOTE}\n${block}` : block,
    trace: buildChatTurnTrace(
      kept.map(k => ({ nodeId: k.nodeId, statement: { text: k.statement, index: k.index } })),
      situationNodes.map(n => n.id),
      labelOnly,
    ),
    usedFallback,
  };
}
