// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529 (t/1524 C; HLD §3.5-3.6 and the §4a conditions, binding): the admin glossary layer of a debate.
//   GET  /api/debates/:id/glossary         the caller's own debate's admin layer, { glossary, version }; approved_by only for admins
//   PUT  /api/debates/:id/glossary         admin only; { baseVersion, entries }; 400 names the field, 409 on a stale baseVersion
//   POST /api/debates/:id/glossary/draft   admin only, never anonymous; one AI draft of one term; 20 per admin per day and a
//                                          server-wide daily token cap on the server's key; persists NOTHING (the editor saves via PUT)
//   GET  /api/entities/similar?q=          admin only, never anonymous; the top 3 registry entities for a term
// Anonymous callers are refused in the HANDLER, not only by the allowlist (which reports until the t/590 flip).
// The community debate's admin PUT is Community's (t/1534). Storage is ServerStorage's (t/1528) and the AI pass and the
// shared validator are Debate Engine's (t/1527), and the entity ranker is Shared Lib's (t/1537): each arrives as a dependency
// (an unwired collaborator throws glossaryUnavailable, which answers 503), so nothing here pretends a missing piece exists.

import type { IncomingMessage, ServerResponse } from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param, query } from '../httpKit.js';
import { requireAdminOrOperator } from './adminGate.js';
import { isHostedAnonymousRequest, isAuthDisabledMode, getStableId } from '../security/userContext.js';
import { isAdmin } from '../community/community.js';
import { getConfig } from '../runtimeConfig.js';
import { admitGlossaryDraft, settleGlossaryDraft } from '../ai/glossaryDraftBudget.js';
import { rankEntitiesForTerm, productionSimilarityDeps } from '../ai/entitySimilarity.js';
import { glossaryPriceFrom, productionPriceSources, type GlossaryPrice, type GlossaryTokenUsage } from '../ai/glossaryDraftPrice.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { parseEntityRefIn } from '../../../../lib/entities/types.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { log } from '../logger.js';
import { debateStoreGlossary, GLOSSARY_OPERATOR_ACTOR } from './glossaryStoreAdapter.js';
import { draftViaSharedPass } from '../ai/glossaryDraftPass.js';
import { entryLink, resolveLinkCard } from '../../../../lib/debate/glossaryLinks.js';
import { loadServerRegistries, productionLinkRegistryReaders, type LinkRegistryReaders } from '../ai/linkRegistries.js';
import { cardsFor } from '../ai/linkCards.js';
import type { LinkKind } from '../../../../lib/linkTargets/types.js';
import * as fileIO from '../storage/fileIO.js';
import {
  validateGlossaryEntries, publicGlossaryEntry, definitionProblem, termProblem, GLOSSARY_MAX_BODY_BYTES, GLOSSARY_MAX_SOURCE_TURNS,
  type DebateGlossary, type DebateGlossaryEntry,
} from './glossaryValidation.js';

const DEBATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** What ServerStorage's (dir, id) glossary helper (t/1528) must offer; `version` is the opaque value baseVersion carries. */
export interface GlossaryStore {
  read(debateId: string, forAdmin: boolean): Promise<{ glossary: DebateGlossary; version: string } | null>;
  write(debateId: string, glossary: DebateGlossary, baseVersion: string | null, turnCount?: number, allowNonEntityLinks?: boolean): Promise<{ ok: true; version: string; glossary: DebateGlossary } | { ok: false; reason: 'conflict' }>;
}

export interface GlossaryDraftArgs { debateId: string; term: string; turns: number[]; apiKey?: string }
export interface GlossaryDraftResult { definition: string; source_turns: number[]; model: string; prompt_version: string; usage: GlossaryTokenUsage }
/** One suggestion, in exactly the shape the desktop findSimilarEntities returns (ElectronMain t/1530, src/main/debateGlossaryTypes.ts), so
 *  the bridge hides which side answered. `ref` is the raw token ('ent-467'); `score` is absent when no cosine was computed. */
export interface SimilarEntity { ref: string; via: 'alias' | 'embedding'; score?: number; name: string; entity_type: string; description: string }
export interface SimilarEntitiesResult { candidates: SimilarEntity[]; preselect: boolean }
export type EntityState = 'approved' | 'proposed' | 'deprecated' | 'merged';

export interface GlossaryRouteDeps {
  store?: GlossaryStore;
  /** The debate's turn count, or null when the caller has no such debate (never a different visitor's). */
  transcriptLength?: (debateId: string) => Promise<number | null>;
  /** The registry state of an entity ref, or null when it does not exist. */
  entityState?: (ref: string) => Promise<EntityState | null>;
  draftTerm?: (args: GlossaryDraftArgs) => Promise<GlossaryDraftResult>;
  rankSimilar?: (q: string) => Promise<SimilarEntitiesResult>;
  /** The registry readers behind link existence checks and cards (t/1621); the storage-backend readers by default. */
  linkReaders?: LinkRegistryReaders;
  /** What a draft costs, priced from the model registry at call time. */
  draftPrice?: GlossaryPrice;
  now?: () => Date;
}


async function defaultTranscriptLength(debateId: string): Promise<number | null> {
  try {
    const session = await fileIO.loadDebateSession(debateId) as { transcript?: unknown[] } | null;
    return Array.isArray(session?.transcript) ? session.transcript.length : null;
  } catch (err) {
    log.api.warn({ component: 'glossary', reason: 'debate_not_found', err: String(err).slice(0, 200) }, 'Glossary: the debate could not be loaded for the caller; answering not found');
    return null;
  }
}

async function defaultEntityState(ref: string): Promise<EntityState | null> {
  const registry = await fileIO.readEntityRegistry();
  const e = registry?.get(ref) as { status?: string; merged_into?: unknown } | undefined;
  if (!e) return null;
  if (e.merged_into) return 'merged';
  return e.status === 'approved' || e.status === 'proposed' || e.status === 'deprecated' ? e.status : null;
}

/** 403 for a hosted anonymous caller, in the shape of the gate's anon_route_blocked, written by the handler itself. */
export function refuseAnonymous(res: ServerResponse): boolean {
  if (!isHostedAnonymousRequest()) return false;
  res.writeHead(403, { 'Content-Type': 'application/json', 'X-Auth-Reason': 'anon_route_blocked' });
  res.end(JSON.stringify({ error: 'Sign in required', reason: 'anon_route_blocked', detail: 'The debate glossary editor is for signed-in administrators.' }));
  return true;
}

/** Answer a failure the caller's catch has already logged: 503 for a collaborator not wired yet, else a recorded 500. */
function respondFailure(res: ServerResponse, op: string, err: unknown): void {
  const what = (err as { glossaryUnavailable?: string })?.glossaryUnavailable;
  if (what) {
    res.setHeader('Retry-After', '60');
    error(res, `${what} is not available yet`, 503, undefined, { code: 'GLOSSARY_UNAVAILABLE' });
    return;
  }
  if ((err as { code?: string }).code === 'invalid_glossary') { error(res, String((err as Error).message), 400, undefined, { code: 'invalid_glossary' }); return; }
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'glossary', level: 'error', message: `Glossary ${op} failed`,
    error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
  });
  error(res, `Glossary ${op} failed`, 500, err);
}

function validId(req: IncomingMessage, res: ServerResponse): string | null {
  let id: string;
  try { id = param(req, 'id', '/api/debates/:id/glossary'); } catch (err) {
    log.api.warn({ component: 'glossary', reason: 'bad_escape' }, 'Glossary: malformed percent escape in the debate id; 400');
    error(res, 'Invalid debate id', 400, err);
    return null;
  }
  if (!DEBATE_ID_RE.test(id) || id === '__proto__') { error(res, 'Invalid debate id', 400); return null; }
  return id;
}

/** The projected glossary with a resolved card beside each linked entry (t/1621, HLD §5). The cards come from Debate Engine's allowlisted resolver, so they are public data for admin and non-admin alike. */
async function withCards(projected: unknown, readers: LinkRegistryReaders): Promise<unknown> {
  const g = projected as { entries?: DebateGlossaryEntry[] };
  if (!Array.isArray(g.entries)) return projected;
  return { ...g, entries: await cardsFor(g.entries, readers) };
}

/** What a reader is allowed to see of the stored glossary: everything for an admin, the public field allowlist for others. */
function projectFor(glossary: DebateGlossary, admin: boolean): unknown {
  // An allowlist for the file as well as the entries: file-level audit fields (updated_by, _saveVersion) never reach a non-admin, even if a store forgot to strip them.
  return admin ? glossary : { schema_version: glossary.schema_version, debate_id: glossary.debate_id, entries: glossary.entries.map(publicGlossaryEntry) };
}

/** What changed, for the log only: ids added, ids removed, and ids whose stored stamp moved (the STORE stamps, not this route). */
function countChanges(previous: DebateGlossaryEntry[], written: DebateGlossaryEntry[]): { added: number; changed: number; removed: number } {
  const before = new Map(previous.map((e) => [e.id, e]));
  const kept = new Set(written.map((e) => e.id));
  let added = 0; let changed = 0;
  for (const e of written) {
    const prior = before.get(e.id);
    if (!prior) added++; else if (prior.updated_at !== e.updated_at) changed++;
  }
  return { added, changed, removed: previous.filter((e) => !kept.has(e.id)).length };
}

/** A refusal of one entry, for a 400. `code` names the reason when the client should branch on it. */
export interface GlossaryLinkProblem { field: string; message: string; code?: string }

export interface GlossaryLinkDeps {
  /** The registry state of an entity ref (existing rule: only an approved entity may be linked). */
  entityState: NonNullable<GlossaryRouteDeps['entityState']>;
  /** The request's topic: whether a link id is a node ref depends on the topic's camp prefixes (t/1969 S5, t/2658). */
  topic: TopicContext;
  readers?: LinkRegistryReaders;
  /** glossary.linkKinds; defaults to the live runtime config, read per request (GLOSSARY_LINK_KINDS, t/1616 HLD §10.1). */
  linkKindsEnabled?: boolean;
  /** The entries as stored now, so a client cannot claim an `added_to_registry` the desktop did not set. */
  previous?: readonly DebateGlossaryEntry[];
}

/**
 * The ONE implementation of the glossary link rules on a write (t/1621, TL p/16#868): Community's admin PUT calls it too.
 * (1) GLOSSARY_LINK_KINDS, read per request: a link to an organization, vocabulary term or lineage item is refused with code
 * link_kinds_disabled while it is off (an entity link, with or without `link`, is always fine). (2) Existence per kind: an entity
 * must be approved; the other kinds must resolve in their registry (lineage by exact key). (3) `added_to_registry` is set only by the
 * desktop when it creates a registry item (v1: no web creation), so the web write may carry it only unchanged from the stored entry.
 * Fails CLOSED: a registry that will not load throws glossaryUnavailable (503), never "does not exist".
 */
export async function checkGlossaryLinks(entries: readonly DebateGlossaryEntry[], deps: GlossaryLinkDeps): Promise<GlossaryLinkProblem | null> {
  const enabled = deps.linkKindsEnabled ?? getConfig().glossary.linkKinds;
  const stored = new Map((deps.previous ?? []).map((e) => [e.id, e]));
  const needed = new Set<LinkKind>();
  for (let i = 0; i < entries.length; i++) {
    const problem = await entryProblem(entries[i], i, enabled, stored, deps);
    if (problem) return problem;
    const link = entryLink(entries[i]);
    if (link && link.kind !== 'entity') needed.add(link.kind);
  }
  return needed.size === 0 ? null : unresolvedLink(entries, needed, deps);
}

/** The rules that need no registry load: the registry-add marker, the flag, and the entity check (an approved entity only). */
async function entryProblem(e: DebateGlossaryEntry, i: number, enabled: boolean, stored: Map<string, DebateGlossaryEntry>, deps: GlossaryLinkDeps): Promise<GlossaryLinkProblem | null> {
  if (e.added_to_registry !== undefined && stored.get(e.id)?.added_to_registry !== e.added_to_registry) {
    return { field: `entries[${i}].added_to_registry`, message: 'can only be set when the desktop adds the item to a registry' };
  }
  const link = entryLink(e);
  if (!link) return null;
  if (link.kind !== 'entity') {
    return enabled ? null : { field: `entries[${i}].link.kind`, message: 'links to organizations, vocabulary terms and lineage items are not enabled yet', code: 'link_kinds_disabled' };
  }
  const parsed = parseEntityRefIn(deps.topic, link.id);
  const state = parsed?.kind === 'entity' ? await deps.entityState(link.id) : null;
  if (state === 'approved') return null;
  return { field: e.entity_ref ? `entries[${i}].entity_ref` : `entries[${i}].link.id`, message: state === null ? 'does not name an entity in the registry' : `names an entity that is ${state}, not approved` };
}

/** The non-entity links must resolve in their registry. A registry that will not load is a 503 (fail closed), never "does not exist". */
async function unresolvedLink(entries: readonly DebateGlossaryEntry[], needed: Set<LinkKind>, deps: GlossaryLinkDeps): Promise<GlossaryLinkProblem | null> {
  const loaded = await loadServerRegistries(deps.readers ?? productionLinkRegistryReaders(), [...needed]);
  const down = Object.keys(loaded.failed)[0];
  if (down) throw Object.assign(new Error(`The ${down} registry could not be loaded`), { glossaryUnavailable: 'The link registry' });
  for (let i = 0; i < entries.length; i++) {
    const link = entryLink(entries[i]);
    if (link && link.kind !== 'entity' && !resolveLinkCard(link, loaded.lookups).found) return { field: `entries[${i}].link.id`, message: `does not name a ${link.kind} in the registry` };
  }
  return null;
}

type Deps = Required<GlossaryRouteDeps>;

function resolveDeps(deps: GlossaryRouteDeps): Deps {
  return {
    store: deps.store ?? debateStoreGlossary,
    transcriptLength: deps.transcriptLength ?? defaultTranscriptLength,
    entityState: deps.entityState ?? defaultEntityState,
    draftTerm: deps.draftTerm ?? draftViaSharedPass, // Debate Engine's draftGlossaryTerm (t/1527), through generateTextByUsage('synthesis.glossary')
    rankSimilar: deps.rankSimilar ?? ((q: string) => rankEntitiesForTerm(q, productionSimilarityDeps())), // t/1537's ranker over the registry and entity_embeddings.json
    draftPrice: deps.draftPrice ?? glossaryPriceFrom(productionPriceSources()),
    linkReaders: deps.linkReaders ?? productionLinkRegistryReaders(),
    now: deps.now ?? (() => new Date()),
  };
}

const adminId = (): string => getStableId() ?? GLOSSARY_OPERATOR_ACTOR;
/** Answer a 4xx naming the offending field and return null, so a reader can `return fieldError(...)`. Shared with the community glossary PUT (t/1566). */
export const bodyError = (res: ServerResponse, message: string, field: string, status = 400): null => { error(res, message, status, undefined, { field }); return null; };

export type PutPayload = { baseVersion: string | null; entries: unknown };

/**
 * The PUT body as { baseVersion, entries }, or null after the 4xx has been written. The pre-write body rules both glossary PUTs share (t/1566):
 * an object, under the size cap (413), baseVersion a string or null. The community PUT parses the string into its numeric version itself.
 */
export function readPutPayload(res: ServerResponse, body: unknown): PutPayload | null {
  const payload = body as { baseVersion?: unknown; entries?: unknown } | null;
  if (typeof payload !== 'object' || payload === null) return bodyError(res, 'Body must be { baseVersion, entries }', 'body');
  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > GLOSSARY_MAX_BODY_BYTES) return bodyError(res, `The glossary is larger than ${GLOSSARY_MAX_BODY_BYTES} bytes`, 'body', 413);
  if (payload.baseVersion !== null && typeof payload.baseVersion !== 'string') return bodyError(res, 'baseVersion must be a string or null', 'baseVersion');
  return { baseVersion: payload.baseVersion, entries: payload.entries };
}

/** The entries that passed the validator and the entity-ref check, or null after the 400/404 has been written. */
async function checkedEntries(res: ServerResponse, d: Deps, topic: TopicContext, id: string, payload: PutPayload, previous: readonly DebateGlossaryEntry[], linkKindsEnabled: boolean): Promise<DebateGlossaryEntry[] | null> {
  const turns = await d.transcriptLength(id);
  if (turns === null) { error(res, 'Debate not found', 404); return null; }
  const checked = validateGlossaryEntries(payload.entries, turns);
  if (!checked.ok) return bodyError(res, `${checked.problem.field} ${checked.problem.message}`, checked.problem.field);
  const badLink = await checkGlossaryLinks(checked.entries, { entityState: d.entityState, topic, readers: d.linkReaders, previous, linkKindsEnabled });
  if (badLink) { error(res, `${badLink.field} ${badLink.message}`, 400, undefined, { field: badLink.field, ...(badLink.code ? { code: badLink.code } : {}) }); return null; }
  return checked.entries;
}

async function putGlossary(d: Deps, topic: TopicContext, req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
  if (refuseAnonymous(res)) return;
  if (!requireAdminOrOperator(res)) return;
  const id = validId(req, res);
  const payload = id === null ? null : readPutPayload(res, body);
  if (id === null || payload === null) return;
  try {
    // glossary.linkKinds is read ONCE per request: the same value drives the route's check and the store's validator (t/1641).
    const linkKinds = getConfig().glossary.linkKinds;
    const existing = await d.store.read(id, true);
    const entries = await checkedEntries(res, d, topic, id, payload, existing?.glossary.entries ?? [], linkKinds);
    if (entries === null) return;
    // The STORE stamps approved_by/updated_at (glossaryFile.stampAudit, the one stamp, which Community's PUT shares); the route passes the checked entries on untouched.
    const written = await d.store.write(id, { schema_version: 1, debate_id: id, entries }, payload.baseVersion, undefined, linkKinds);
    if (!written.ok) { error(res, 'The glossary changed since you loaded it; reload and apply your edit again', 409, undefined, { code: 'version_conflict' }); return; }
    const { added, changed, removed } = countChanges(existing?.glossary.entries ?? [], written.glossary.entries);
    log.api.info({ component: 'glossary', op: 'put', debateId: id.slice(0, 64), entries: written.glossary.entries.length, added, changed, removed }, 'Glossary saved by an admin');
    json(res, { ok: true, version: written.version, glossary: written.glossary });
  } catch (err) {
    log.api.warn({ component: 'glossary', op: 'put', err: String(err).slice(0, 200) }, 'Glossary write failed');
    respondFailure(res, 'write', err);
  }
}

async function getGlossary(d: Deps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const id = validId(req, res);
  if (id === null) return;
  try {
    if (await d.transcriptLength(id) === null) { error(res, 'Debate not found', 404); return; }
    const admin = isAuthDisabledMode() || isAdmin();
    const stored = await d.store.read(id, admin);
    res.setHeader('Cache-Control', 'no-store');
    json(res, stored ? { glossary: await withCards(projectFor(stored.glossary, admin), d.linkReaders), version: stored.version } : { glossary: null, version: null });
  } catch (err) {
    log.api.warn({ component: 'glossary', op: 'get', err: String(err).slice(0, 200) }, 'Glossary read failed');
    respondFailure(res, 'read', err);
  }
}

type DraftRequest = { term: string; turns: number[]; apiKey?: string };

/** The draft body, or null after the 400 has been written. The turn range is checked later, against the transcript. */
function readDraftBody(res: ServerResponse, body: unknown): DraftRequest | null {
  const payload = body as { term?: unknown; turns?: unknown; apiKey?: unknown } | null;
  const why = termProblem(payload?.term);
  if (why) return bodyError(res, `term ${why}`, 'term');
  const turns = payload?.turns ?? [];
  if (!Array.isArray(turns) || turns.length > GLOSSARY_MAX_SOURCE_TURNS) return bodyError(res, `turns must be an array of at most ${GLOSSARY_MAX_SOURCE_TURNS} turn indexes`, 'turns');
  const ownKey = typeof payload?.apiKey === 'string' && payload.apiKey.length > 0 ? payload.apiKey : undefined; // BYOK: not the server's key, not counted (TL t/1529#4)
  return { term: (payload!.term as string).trim(), turns: turns as number[], ...(ownKey ? { apiKey: ownKey } : {}) };
}

/** True when a turn index is outside the transcript (and the 400 has been written). */
function turnOutOfRange(res: ServerResponse, turns: number[], length: number): boolean {
  const bad = turns.findIndex((t) => !Number.isInteger(t) || t < 0 || t >= length);
  if (bad < 0) return false;
  bodyError(res, `turns[${bad}] must be an integer turn index below ${length}`, `turns[${bad}]`);
  return true;
}

type Admitted = Extract<Awaited<ReturnType<typeof admitGlossaryDraft>>, { admitted: true }>;

/** Reserve the server-key budget for a draft; the reservation, or null after the 429 has been written. */
async function reserveDraft(d: Deps, res: ServerResponse): Promise<Admitted | null> {
  const cfg = getConfig().glossary;
  // The estimate is priced NOW from the registry, so a price change tightens the cap with no code change (TL p/16#833). An unpriced model throws (503).
  const estimateMicroUsd = await d.draftPrice.estimateMicroUsd({ inputTokens: cfg.draftEstimateInputTokens, outputTokens: cfg.draftEstimateOutputTokens });
  const admission = await admitGlossaryDraft(adminId(), { perAdminPerDay: cfg.draftPerAdminPerDay, dailyCapMicroUsd: Math.round(cfg.draftDailyUsdCap * 1_000_000), estimateMicroUsd }, d.now());
  if (admission.admitted) return admission;
  const retryAfter = Math.max(1, Math.ceil((Date.parse(admission.resetsAt) - d.now().getTime()) / 1000));
  log.api.warn({ component: 'glossary', reason: admission.reason, limit: admission.limit }, 'Glossary AI draft refused: a daily limit was reached');
  getGlobalRecorder()?.record({ type: 'system.error', component: 'glossary', level: 'warn', message: `Glossary AI draft refused: ${admission.reason}`, data: { limit: admission.limit } });
  res.setHeader('Retry-After', String(retryAfter));
  const perAdmin = admission.reason === 'admin_daily';
  error(res, perAdmin ? 'You have used your AI drafts for today' : "Today's AI draft budget is used up", 429, undefined,
    { code: perAdmin ? 'glossary_draft_limit' : 'glossary_draft_budget', limit: admission.reason === 'admin_daily' ? admission.limit : admission.limit / 1_000_000, resetsAt: admission.resetsAt });
  return null;
}

/** What the call really cost; the estimate when the price cannot be read now (the reservation then stands as the charge). */
async function actualMicroUsd(d: Deps, usage: GlossaryTokenUsage, fallback: number, servedModel?: string): Promise<number> {
  try { return await d.draftPrice.costMicroUsd(usage, servedModel, fallback); } catch (err) {
    log.api.warn({ component: 'glossary', reason: 'cost_unreadable', err: String(err).slice(0, 200) }, 'Glossary draft: the price could not be read to settle; keeping the reserved estimate as the charge');
    return fallback;
  }
}

/** Settle the reservation with what the call really cost and record that SETTLED amount on the flight recorder, as an ai.call_by_usage
 *  event for synthesis.glossary, so the exact spend survives the 2-day glossary-draft-spend day file (t/1561, SO p/59#312). A BYOK draft
 *  is recorded too (byok: true; it was not reserved, so nothing is settled). */
async function settleAndRecord(d: Deps, admitted: Admitted | null, usage: GlossaryTokenUsage, servedModel: string | undefined, outcome: 'ok' | 'unusable'): Promise<void> {
  const microUsd = await actualMicroUsd(d, usage, admitted?.reservation.estimateMicroUsd ?? 0, servedModel);
  if (admitted) await settleGlossaryDraft(admitted.reservation, microUsd);
  getGlobalRecorder()?.record({
    type: 'ai.call_by_usage', component: 'glossary', level: 'info', message: 'generateTextByUsage settled: synthesis.glossary',
    data: { usageId: 'synthesis.glossary', model: servedModel, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, microUsd, outcome, byok: admitted === null },
  });
}

/** The pass found no usable draft: charge what any model call cost (nothing when none was made), then answer 502. */
async function unusableDraft(d: Deps, res: ServerResponse, admitted: Admitted | null, usage: GlossaryTokenUsage, servedModel?: string): Promise<null> {
  const called = usage.inputTokens + usage.outputTokens > 0;
  if (admitted && !called) await settleGlossaryDraft(admitted.reservation, 0, true);
  if (called) await settleAndRecord(d, admitted, usage, servedModel, 'unusable');
  log.api.warn({ component: 'glossary', reason: 'draft_unusable', called }, 'Glossary AI draft produced nothing usable');
  error(res, 'The AI draft was not usable; try again or write the definition yourself', 502, undefined, { code: 'glossary_draft_unusable' });
  return null;
}

/** Run the pass under the reservation and settle it either way; the result, or null after the 502 has been written. */
async function runDraft(d: Deps, res: ServerResponse, id: string, request: DraftRequest, admitted: Admitted | null): Promise<GlossaryDraftResult | null> {
  let result: GlossaryDraftResult;
  try {
    result = await d.draftTerm({ debateId: id, term: request.term, turns: request.turns, ...(request.apiKey ? { apiKey: request.apiKey } : {}) });
  } catch (err) {
    const flagged = err as { draftUnusable?: boolean; usage?: GlossaryTokenUsage; servedModel?: string };
    if (flagged.draftUnusable && flagged.usage) return unusableDraft(d, res, admitted, flagged.usage, flagged.servedModel);
    log.api.warn({ component: 'glossary', op: 'draft', err: String(err).slice(0, 200) }, 'Glossary AI pass failed; releasing the reservation');
    if (admitted) await settleGlossaryDraft(admitted.reservation, 0, true);
    throw err;
  }
  await settleAndRecord(d, admitted, result.usage, result.model, 'ok');
  const bad = definitionProblem(result.definition);
  if (!bad) return result;
  log.api.warn({ component: 'glossary', reason: 'draft_rejected', why: bad }, 'Glossary AI draft rejected: the model output is not an acceptable definition');
  error(res, 'The AI draft was not usable; try again or write the definition yourself', 502, undefined, { code: 'glossary_draft_unusable' });
  return null;
}

async function draftGlossary(d: Deps, req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
  if (refuseAnonymous(res)) return;
  if (!requireAdminOrOperator(res)) return;
  const id = validId(req, res);
  const request = id === null ? null : readDraftBody(res, body);
  if (id === null || request === null) return;
  try {
    const length = await d.transcriptLength(id);
    if (length === null) { error(res, 'Debate not found', 404); return; }
    if (turnOutOfRange(res, request.turns, length)) return;
    const admitted = request.apiKey ? null : await reserveDraft(d, res);
    if (!request.apiKey && admitted === null) return;
    const result = await runDraft(d, res, id, request, admitted);
    if (result) json(res, { definition: result.definition.trim(), source_turns: result.source_turns, model: result.model, prompt_version: result.prompt_version });
  } catch (err) {
    log.api.warn({ component: 'glossary', op: 'draft', err: String(err).slice(0, 200) }, 'Glossary AI draft failed');
    respondFailure(res, 'draft', err);
  }
}

async function similarEntities(d: Deps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (refuseAnonymous(res)) return;
  if (!requireAdminOrOperator(res)) return;
  const q = query(req, 'q')?.trim() ?? '';
  if (q.length < 1 || q.length > 200) { bodyError(res, 'q must be 1 to 200 characters', 'q'); return; }
  try {
    res.setHeader('Cache-Control', 'no-store');
    const found = await d.rankSimilar(q);
    json(res, { candidates: found.candidates.slice(0, 3), preselect: found.preselect });
  } catch (err) {
    log.api.warn({ component: 'glossary', op: 'similar', err: String(err).slice(0, 200) }, 'Entity similarity search failed');
    respondFailure(res, 'similar search', err);
  }
}

export function registerGlossaryRoutes(r: Router, ctx: ServerCtx, deps: GlossaryRouteDeps = {}): void {
  const d = resolveDeps(deps);
  const { get, put, post } = r;
  get('/api/debates/:id/glossary', (req, res) => getGlossary(d, req, res));
  put('/api/debates/:id/glossary', async (req, res, body) => putGlossary(d, await ctx.topic.current(), req, res, body));
  post('/api/debates/:id/glossary/draft', (req, res, body) => draftGlossary(d, req, res, body));
  get('/api/entities/similar', (req, res) => similarEntities(d, req, res));
}
