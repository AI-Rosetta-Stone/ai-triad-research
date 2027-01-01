import fs from 'fs';
import path from 'path';
import { ActionableError, errorMessage } from '../debate/errors.js';
import { OLLAMA_DEFAULT_BASE_URL, normalizeOllamaBaseUrl } from '../ai-client/ollamaUrl.js';
import { capReply, OLLAMA_MAX_LIST_BYTES } from '../ai-client/providers/ollamaShared.js';
import { registerDynamicModels, type DynamicModelEntry } from '../ai-client/registry.js';
import type { FetchFn } from '../ai-client/types.js';
import { assertKeyForBackend, isKeyRoutingRefusal, listingNotConfiguredHint, LISTING_WARN } from '../ai-client/apiKeyFallback.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { findDanglingRefs, findChainlessDefaults, KNOWN_VERBATIM } from '../ai-config/validate.js';
import codeReferencedModels from '../ai-config/codeReferencedModels.json' with { type: 'json' };
import {
  referenceSlots, curateByFamily, partialCatalog, codeReferencedAbsent, computeProposal, applyProposal, proposalHash, catalogFingerprint, diffProposals, crossFamilyChanges, describeModelChanges, proposedModels, hasModelChanges, asRegistered,
  type CodeReferencedAbsence, type ModelChanges, type AlreadyRegistered, type ProposedModels, type PartialCatalog, type PinnedCandidate, type Proposal,
} from './refreshPolicy.js';
import { placeInPicker, hiddenModelsNote } from './pickerPlacement.js';
import { discoverListedModels } from './vendorListDiscovery.js';
import { ignoredMatcher, withoutIgnored, type IgnoredModel } from './ignoredModels.js';

// ── Types ──────────────────────────────────────────────────────────────────────

export interface ModelEntry {
  id: string;
  apiModelId: string;
  label: string;
  backend: string;
}

export interface AIModelsConfig {
  backends: { id: string; label: string }[];
  models: ModelEntry[];
  defaults: Record<string, string>;
  // Runtime-affecting model-id reference surfaces. Previously omitted from this
  // type — they survived only by JSON round-trip through load/saveModelConfig.
  // Made type-visible (t/2039) so the refresh repair pass + guard can operate on
  // them. `debateTiers` carries a leading "_comment" string key alongside the
  // per-tier backend maps.
  debateTiers?: Record<string, string | Record<string, string>>;
  fallbackChains?: Record<string, string[]>;
  purposeModels?: Record<string, string>;
  /** t/3872: retired id -> replacement. Hand-edited; a refresh keeps the retired entries. */
  retiredModels?: Record<string, string>;
  lastRefreshed: string | null;
  /** Models a person declined: a refresh never offers them (t/3378). Hand-edited. */
  ignoredModels?: IgnoredModel[];
  /** Append-only audit of accepted refresh proposals (t/4160). Written in the same write as the change it approves. */
  signoffs?: SignoffRecord[];
}

export interface BackendResult {
  ok: boolean;
  count: number;
  error?: string;
}

/** Targets a refresh drops from one `fallbackChains` entry on its own; `chain` is that entry's key (t/3005). */
export interface PrunedChain {
  chain: string;
  removed: string[];
}

export interface RefreshResult {
  gemini:   BackendResult;
  claude:   BackendResult;
  groq:     BackendResult;
  openai:   BackendResult;
  deepseek: BackendResult;
  moonshot: BackendResult;
  xai:      BackendResult;
  /** Never discovered: Z.AI offers no model list. Carries that in words. */
  zai:      BackendResult;
  ollama:   BackendResult;
  /** Size of the whole registry after the refresh. NOT the number of new models: see `modelChanges` (t/3005). */
  totalModels: number;
  /** What this refresh adds, removes and relabels; set whenever a proposal is (dry run, write or refusal). */
  modelChanges?: ModelChanges;
  /** Set on every result, `[]` when none. A write applies them without them being proposal slots, so show them
   *  before an accept; `configWarning` also names them, but a refusal overwrites it. */
  prunedChains?: PrunedChain[];
  /** Set on every result, `[]` when none: vendor models not added because they are registered under another id (t/3017). */
  alreadyRegistered?: AlreadyRegistered[];
  // t/2039 validate-before-write guard outcome (consumed by the Settings panel,
  // t/2041). `written` is false iff the guard REFUSED to persist because the
  // repaired registry would still be invalid — in that case ai-models.json is
  // left byte-untouched. `configWarning` is present iff there is something to
  // report: the refusal reason when !written, or a non-fatal note when repairs
  // were applied on the successful-write path.
  written: boolean;
  configWarning?: string;
  // t/3553 drop policy. `refusal` names why nothing was written; `proposal` is what an explicit accept would
  // apply; `pinnedCandidates` is informational and never part of the proposal (SO e/263#4).
  refusal?: RefreshRefusal;
  proposal?: Proposal;
  pinnedCandidates?: PinnedCandidate[];
  catalogSources?: Record<string, CatalogSource>;
  /**
   * Replace mode only: registered ids a written refresh would drop this run (t/4159): absent from their vendor's
   * authoritative catalog, or an older unpinned model curated away in its family. Unreferenced ones drop without a
   * proposal, so this is the only signal for them; read by the models:drift check (lib/electron-shared/modelsDrift.ts).
   */
  removedModels?: string[];
  /** Listed, unregistered ids whose name has no tier word, so nothing adds them (t/2968). */
  unplacedModels?: string[];
  /**
   * Replace mode only: the subset of registered models whose apiModelId the vendor's RAW catalog listing no
   * longer contains (t/4199). Unlike `removedModels`, it excludes models a refresh would merely curate away
   * (older in their family, or filtered out by type). Read by models:drift.
   */
  delistedModels?: string[];
  dryRun?: boolean;
  signoff?: SignoffRecord;
}

export interface ModelDiscoveryDeps {
  loadApiKey: (backend: string) => string | null;
  repoRoot: string;
  /**
   * Registered ids that code names as literals, which the refresh pins (t/3553 item 1). Omit it in production: the
   * default is the bundled `lib/ai-config/codeReferencedModels.json`, because the refresh runs where there's no
   * source tree to scan. Tests inject a list.
   */
  codeReferencedIds?: readonly string[];
}

// ── Config I/O ─────────────────────────────────────────────────────────────────

function configPath(repoRoot: string): string {
  return path.join(repoRoot, 'ai-models.json');
}

export function loadModelConfig(repoRoot: string): AIModelsConfig {
  const raw = fs.readFileSync(configPath(repoRoot), 'utf-8');
  return JSON.parse(raw) as AIModelsConfig;
}

export function saveModelConfig(repoRoot: string, config: AIModelsConfig): void {
  fs.writeFileSync(configPath(repoRoot), JSON.stringify(config, null, 2) + '\n', 'utf-8');
}

/**
 * `err` with the key written as `***`. fetch puts a whole header value in its error when the key has a line break
 * inside it, so an error from a keyed call is cleaned before it is logged, recorded or returned (t/3682).
 */
function withoutKey(err: unknown, apiKey: string): Error {
  const e = err as Error;
  // fetch trims a header value, so the trimmed key is what its message can hold.
  const key = apiKey.trim();
  const clean = (text: string): string => (key ? text.split(key).join('***') : text);
  const safe = new Error(clean(e?.message ?? String(err)));
  safe.name = e?.name ?? 'Error';
  safe.stack = clean(e?.stack ?? '');
  return safe;
}

// ── Gemini: GET /v1beta/models ─────────────────────────────────────────────────

interface GeminiModelInfo {
  name: string;
  displayName: string;
  supportedGenerationMethods: string[];
}

type GeminiTier = 'pro' | 'flash' | 'flash-lite';

function classifyGeminiTier(id: string): GeminiTier | null {
  if (id.includes('-flash-lite')) return 'flash-lite';
  if (id.includes('-flash')) return 'flash';
  if (id.includes('-pro')) return 'pro';
  return null;
}

/** Listed Gemini text ids whose name has no tier word, so no default or tier can follow them (t/2968: gemini-4-hydrogen). */
function unplacedGeminiIds(listed: ReadonlySet<string> | undefined): string[] {
  return [...(listed ?? [])].filter((id) => isGeminiTextName(id) && classifyGeminiTier(id) === null);
}

/** One authoritative backend's catalog: the curation candidates, and the raw vendor ids. */
interface Listing { backend: string; models: ModelEntry[]; listed?: ReadonlySet<string> }

/** Registry entries of this backend that the vendor lists (raw) but the candidate list does not carry. */
function listedOnly(d: Listing, registered: readonly ModelEntry[]): ModelEntry[] {
  const candidates = new Set(d.models.map((m) => m.id));
  return registered.filter((m) => m.backend === d.backend && !candidates.has(m.id) && d.listed?.has(m.apiModelId));
}

/** The registry ids the vendor still has: what absence is judged on, never the filtered list alone (t/2968). */
function vendorIds(d: Listing, registered: readonly ModelEntry[]): Set<string> {
  return new Set([...d.models, ...listedOnly(d, registered)].map((m) => m.id));
}

/**
 * Listed entries a refresh keeps unchanged although no candidate matches them: a selection or code pins them, or their
 * tier cannot be told from the name. Never proposed for removal; one WARN names those with no tier word.
 */
function heldEntries(authoritative: readonly Listing[], registered: readonly ModelEntry[], pinned: ReadonlyMap<string, string[]>): ModelEntry[] {
  const unplaced = new Set(authoritative.filter((d) => d.backend === 'gemini').flatMap((d) => unplacedGeminiIds(d.listed)));
  const held = authoritative.flatMap((d) => listedOnly(d, registered)).filter((m) => pinned.has(m.id) || unplaced.has(m.apiModelId));
  if (held.length > 0) {
    const message = `Model refresh kept ${held.length} listed model(s) it cannot place (no tier word, or filtered by type): ${held.map((m) => m.id).sort().join(', ')}`;
    console.warn(`[ModelDiscovery] ${message}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'model-discovery-refresh', level: 'warn', message, data: { held: held.length } });
  }
  return held;
}

function extractGeminiVersion(id: string): number {
  const match = id.match(/^gemini-(\d+(?:\.\d+)?)/);
  return match ? parseFloat(match[1]) : 0;
}

const GEMINI_EXCLUDE_RE = /tts|robotics|agent|image|audio|embed|aqa|lyria|transcribe|banana|computer-use/i;
/** Whole name words only: a non-text family (live, omni, decision), or a `-latest` alias of a model already listed. */
const GEMINI_EXCLUDE_WORD_RE = /-(?:live|omni|decision|latest)(?=-|$)/i;

/** A Gemini text model by name. No version number is assumed (t/3374: `gemini-helium`). */
function isGeminiTextName(id: string): boolean {
  return id.startsWith('gemini-') && !GEMINI_EXCLUDE_RE.test(id) && !GEMINI_EXCLUDE_WORD_RE.test(id);
}

/**
 * Every Gemini text model the catalog lists, BEFORE family curation (t/3553). One with no tier word or version has no
 * family, so curation keeps it and a refresh offers it as a new model; it never fills a default or tier (t/3374). The refresh curates these
 * with the pinned set (refreshPolicy.curateByFamily), and measures a partial catalog against them.
 */
export function geminiCandidates(rawModels: GeminiModelInfo[]): ModelEntry[] {
  return rawModels
    .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
    .map(m => ({ ...m, id: m.name.replace('models/', '') }))
    .filter(m => isGeminiTextName(m.id))
    .map(m => ({ id: m.id, apiModelId: m.id, label: m.displayName || m.id, backend: 'gemini' }));
}

/** Latest model per tier, with no pinned set: the unpinned view of the curation (kept for its callers and tests). */
export function curateGeminiModels(rawModels: GeminiModelInfo[]): ModelEntry[] {
  const candidates = rawModels
    .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
    .map(m => ({ ...m, id: m.name.replace('models/', '') }))
    .filter(m => isGeminiTextName(m.id));

  const byTier = new Map<GeminiTier, { info: (typeof candidates)[0]; version: number }>();

  for (const m of candidates) {
    const tier = classifyGeminiTier(m.id);
    if (!tier) continue;
    const version = extractGeminiVersion(m.id);
    const existing = byTier.get(tier);
    if (!existing || version > existing.version ||
        (version === existing.version && m.id.length < existing.info.id.length)) {
      byTier.set(tier, { info: m, version });
    }
  }

  return [...byTier.values()].map(({ info }) => ({
    id: info.id,
    apiModelId: info.id,
    label: info.displayName || info.id,
    backend: 'gemini',
  }));
}

export async function discoverGeminiModels(apiKey: string, rawIds?: Set<string>): Promise<ModelEntry[]> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100`;
  const resp = await fetch(url, { headers: { 'x-goog-api-key': apiKey } });
  if (!resp.ok) {
    const body = await resp.text();
    throw new ActionableError({
      goal: 'Discover available Gemini models',
      problem: `Gemini models API returned HTTP ${resp.status}: ${body.slice(0, 200)}`,
      location: 'modelDiscovery.discoverGeminiModels',
      nextSteps: ['Check your API key is valid', 'Verify network connectivity', 'The API may be temporarily unavailable'],
    });
  }
  const json = await resp.json() as { models: GeminiModelInfo[] };
  /** Raw vendor ids, before any type filter or curation, recorded for the drift check (t/4199). */
  for (const m of json.models ?? []) rawIds?.add(m.name.replace(/^models\//, ''));
  return geminiCandidates(json.models);
}

// ── Groq: GET /openai/v1/models ────────────────────────────────────────────────

interface GroqModelInfo {
  id: string;
  owned_by: string;
  active: boolean;
}

export async function discoverGroqModels(apiKey: string, rawIds?: Set<string>): Promise<ModelEntry[]> {
  const resp = await fetch('https://api.groq.com/openai/v1/models', {
    headers: { 'Authorization': `Bearer ${apiKey}` },
  });
  if (!resp.ok) {
    const body = await resp.text();
    throw new ActionableError({
      goal: 'Discover available Groq models',
      problem: `Groq models API returned HTTP ${resp.status}: ${body.slice(0, 200)}`,
      location: 'modelDiscovery.discoverGroqModels',
      nextSteps: ['Check your API key is valid', 'Verify network connectivity', 'The API may be temporarily unavailable'],
    });
  }
  const json = await resp.json() as { data: GroqModelInfo[] };
  /** Raw vendor ids, before any type filter or curation, recorded for the drift check (t/4199). */
  for (const m of json.data ?? []) rawIds?.add(m.id);

  return json.data
    .filter(m => m.active !== false)
    .filter(m => {
      const id = m.id.toLowerCase();
      // orpheus / tts: text-to-speech, not a text model (CL p/742#3).
      return !id.includes('whisper') && !id.includes('embed') && !id.includes('guard') && !id.includes('orpheus') && !id.includes('tts');
    })
    .map(m => {
      const friendlyId = 'groq-' + m.id
        .replace(/^meta-llama\//, '')
        .replace(/^mistralai\//, '')
        .replace(/-instruct$/, '')
        .replace(/[^a-z0-9.-]/gi, '-')
        .toLowerCase();
      const label = m.id
        .replace(/^meta-llama\//, '')
        .replace(/^mistralai\//, '')
        .replace(/-/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase());
      return { id: friendlyId, apiModelId: m.id, label, backend: 'groq' };
    });
}

// ── Anthropic: live /v1/models catalog + candidate-probe fallback ──────────────

interface AnthropicModelInfo {
  id: string;
  display_name: string;
  type: string;
}

const CLAUDE_EXCLUDE_RE = /image|embed|tts|audio/i;

function claudeFriendlyId(apiModelId: string): string {
  return apiModelId
    .replace(/-\d{8}$/, '')
    .replace(/^claude-3-5-/, 'claude-3.5-');
}

export function curateClaudeModels(rawModels: AnthropicModelInfo[]): ModelEntry[] {
  const entries = rawModels
    .filter(m => m.id.startsWith('claude-'))
    .filter(m => !CLAUDE_EXCLUDE_RE.test(m.id))
    .map(m => ({
      id: claudeFriendlyId(m.id),
      apiModelId: m.id,
      label: m.display_name || m.id,
      backend: 'claude',
    }));

  // Dedup: two IDs that share a friendlyId (e.g. alias + dated version) → keep
  // the longer apiModelId (dated/specific wins over the alias).
  const seen = new Map<string, ModelEntry>();
  for (const m of entries) {
    const existing = seen.get(m.id);
    if (!existing || m.apiModelId.length > existing.apiModelId.length) {
      seen.set(m.id, m);
    }
  }
  return [...seen.values()];
}

// Probe list: fallback when the live catalog is unreachable.
const CLAUDE_CANDIDATES: { apiModelId: string; label: string }[] = [
  { apiModelId: 'claude-opus-5',                  label: 'Opus 5 (alias)' },
  { apiModelId: 'claude-opus-5-5',                label: 'Opus 5.5 (alias)' },
  { apiModelId: 'claude-sonnet-5',                label: 'Sonnet 5 (alias)' },
  { apiModelId: 'claude-sonnet-5-5',              label: 'Sonnet 5.5 (alias)' },
  { apiModelId: 'claude-opus-4-8',                label: 'Opus 4.8 (alias)' },
  { apiModelId: 'claude-fable-5',                 label: 'Fable 5 (alias)' },
  { apiModelId: 'claude-fable-5-1',               label: 'Fable 5.1 (alias)' },
  { apiModelId: 'claude-opus-4-6-20250514',       label: 'Opus 4.6' },
  { apiModelId: 'claude-sonnet-4-6-20250514',     label: 'Sonnet 4.6' },
  { apiModelId: 'claude-sonnet-4-5-20241022',     label: 'Sonnet 4.5 (Oct 2024)' },
  { apiModelId: 'claude-sonnet-4-5-20250514',     label: 'Sonnet 4.5 (May 2025)' },
  { apiModelId: 'claude-opus-4-20250514',         label: 'Opus 4' },
  { apiModelId: 'claude-sonnet-4-20250514',       label: 'Sonnet 4' },
  { apiModelId: 'claude-haiku-5-5',               label: 'Haiku 5.5 (alias)' },
  { apiModelId: 'claude-haiku-4-5-20251001',      label: 'Haiku 4.5' },
  { apiModelId: 'claude-3-5-haiku-20241022',      label: 'Haiku 3.5' },
  { apiModelId: 'claude-3-5-sonnet-20241022',     label: 'Sonnet 3.5 v2 (Oct 2024)' },
  { apiModelId: 'claude-3-5-sonnet-20240620',     label: 'Sonnet 3.5 (Jun 2024)' },
  { apiModelId: 'claude-sonnet-4-6',              label: 'Sonnet 4.6 (alias)' },
  { apiModelId: 'claude-opus-4-6',                label: 'Opus 4.6 (alias)' },
];

async function probeClaudeCandidates(apiKey: string): Promise<ModelEntry[]> {
  console.log(`[ModelDiscovery] Claude catalog unavailable — probing ${CLAUDE_CANDIDATES.length} candidates...`);
  const results: ModelEntry[] = [];

  const probeModel = async (candidate: typeof CLAUDE_CANDIDATES[0]): Promise<boolean> => {
    try {
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: candidate.apiModelId,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      });
      const valid = resp.status !== 404;
      const bodySnippet = await resp.text().then(t => t.slice(0, 100));
      console.log(`[ModelDiscovery] Claude probe ${candidate.apiModelId}: ${resp.status} ${valid ? 'VALID' : 'NOT FOUND'} ${bodySnippet}`);
      return valid;
    } catch (error) {
      const err = withoutKey(error, apiKey);
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'model-discovery',
        level: 'error',
        message: 'Claude model probe failed',
        error: { name: err.name, message: String(err), stack: err.stack },
      });
      console.warn(`[ModelDiscovery] Claude probe ${candidate.apiModelId} failed:`, err);
      return false;
    }
  };

  for (let i = 0; i < CLAUDE_CANDIDATES.length; i += 3) {
    const batch = CLAUDE_CANDIDATES.slice(i, i + 3);
    const probes = await Promise.all(batch.map(c => probeModel(c).then(valid => ({ ...c, valid }))));
    for (const p of probes) {
      if (p.valid) {
        results.push({ id: claudeFriendlyId(p.apiModelId), apiModelId: p.apiModelId, label: p.label, backend: 'claude' });
      }
    }
  }

  const seen = new Map<string, ModelEntry>();
  for (const m of results) {
    const existing = seen.get(m.id);
    if (!existing || m.apiModelId.length > existing.apiModelId.length) {
      seen.set(m.id, m);
    }
  }
  return [...seen.values()];
}

export async function discoverClaudeModels(apiKey: string): Promise<ModelEntry[]> {
  return (await discoverClaudeCatalog(apiKey)).models;
}

/**
 * Claude discovery, with WHERE the list came from (t/3553, SO e/263#2 cond 2). `catalog` = the authoritative
 * /v1/models listing. `probe` = the hand-picked candidate fallback: never authoritative, so the refresh treats a
 * probe-sourced backend as additive only and never lets it drive a drop.
 */
export async function discoverClaudeCatalog(apiKey: string, allowProbe = true, rawIds?: Set<string>): Promise<{ models: ModelEntry[]; source: 'catalog' | 'probe' }> {
  try {
    const resp = await fetch('https://api.anthropic.com/v1/models', {
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
    });
    if (resp.ok) {
      const json = await resp.json() as { data: AnthropicModelInfo[] };
      /** Raw vendor ids, before any type filter or curation, recorded for the drift check (t/4199). */
      for (const m of json.data ?? []) rawIds?.add(m.id);
      const models = curateClaudeModels(json.data ?? []);
      if (models.length > 0) {
        console.log(`[ModelDiscovery] Claude: ${models.length} models via /v1/models catalog`);
        return { models, source: 'catalog' };
      }
      console.warn('[ModelDiscovery] Claude /v1/models returned empty list; falling back to probe');
    } else {
      const body = await resp.text();
      console.warn(`[ModelDiscovery] Claude /v1/models HTTP ${resp.status}: ${body.slice(0, 100)}; falling back to probe`);
    }
  } catch (error) {
    const err = withoutKey(error, apiKey);
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'model-discovery',
      level: 'error',
      message: 'Claude /v1/models catalog fetch failed',
      error: { name: err.name, message: String(err), stack: err.stack },
    });
    console.warn('[ModelDiscovery] Claude /v1/models failed; falling back to probe:', err);
  }

  // The probe sends real /v1/messages requests (spend). A catalog-only run must never reach it (t/4159).
  if (!allowProbe) {
    throw new ActionableError({
      goal: 'Read the Claude model catalog',
      problem: 'Claude /v1/models catalog unavailable; this is a catalog-only run, so the paid candidate probe was not used',
      location: 'lib/electron-shared/modelDiscovery.ts discoverClaudeCatalog',
      nextSteps: ['Retry later', 'Check ANTHROPIC_API_KEY is valid for the Models API'],
    });
  }
  return { models: await probeClaudeCandidates(apiKey), source: 'probe' };
}

// Claude's offline fallback (when live discovery fails) is DERIVED from ai-models.json, not a hardcoded
// catalog (t/3661): the call sites below use `config.models.filter(m => m.backend === 'claude')`, the
// same filter every other backend already uses for its fallback. No hand-maintained copy to drift from
// the registry — a Claude model added to ai-models.json appears here automatically, and a retired one
// can't linger in a user-facing menu. (Removed getKnownClaudeModels(); t/3657 had refreshed its stale
// entries, but a resolution-checked duplicate is still a duplicate — the registry is the single source.)

// OpenAI, Kimi and xAI are listed by vendorListDiscovery.ts (t/3682). Z.AI offers no model list and azure's names are
// each customer's own deployments, so their ai-models.json entries are kept by hand.

// ── DeepSeek: OpenAI-compatible GET /models ────────────────────────────────────

export async function discoverDeepSeekModels(apiKey: string, rawIds?: Set<string>): Promise<ModelEntry[]> {
  const resp = await fetch('https://api.deepseek.com/models', {
    headers: { 'Authorization': `Bearer ${apiKey}` },
  });
  if (!resp.ok) {
    const body = await resp.text();
    throw new ActionableError({
      goal: 'Discover available DeepSeek models',
      problem: `DeepSeek models API returned HTTP ${resp.status}: ${body.slice(0, 200)}`,
      location: 'modelDiscovery.discoverDeepSeekModels',
      nextSteps: ['Check your API key is valid', 'Verify network connectivity', 'The API may be temporarily unavailable'],
    });
  }
  const json = await resp.json() as { data: { id: string; owned_by: string }[] };
  /** Raw vendor ids, before any type filter or curation, recorded for the drift check (t/4199). */
  for (const m of json.data ?? []) rawIds?.add(m.id);

  return (json.data ?? [])
    .filter(m => {
      const id = m.id.toLowerCase();
      return !id.includes('embed') && !id.includes('whisper');
    })
    .map(m => {
      const friendlyId = 'deepseek-' + m.id.replace(/[^a-z0-9.-]/gi, '-').toLowerCase();
      const label = m.id.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      return { id: friendlyId, apiModelId: m.id, label, backend: 'deepseek' };
    });
}

// ── Ollama: GET /api/tags ──────────────────────────────────────────────────────

interface OllamaTagsEntry {
  name: string;
  model?: string;
  size?: number;
  details?: { family?: string; parameter_size?: string; quantization_level?: string };
  remote_host?: unknown;
  remote_model?: unknown;
}

/** A model on an Ollama server, as /api/tags reports it (t/1512). */
export interface OllamaModel {
  name: string;
  size: number;
  family?: string;
  parameter_size?: string;
  quantization?: string;
  /** The model's context length from /api/show, when the server reported it. */
  num_ctx?: number;
  /** /api/show lists `thinking`: the model reasons before it answers (t/3423). */
  thinking?: boolean;
  /** Whether the model runs away from this server, in Ollama's cloud (t/3873). `null`: it could not be checked, so treat it as remote. */
  remote: boolean | null;
}

const OLLAMA_LIST_TIMEOUT_MS = 8000;
const OLLAMA_SHOW_TIMEOUT_MS = 3000;
const OLLAMA_SHOW_MAX_MODELS = 50;

/** What /api/show reports for one model: its context length and its `capabilities` array (absent on older Ollama). */
interface OllamaShowInfo { numCtx?: number; capabilities?: string[]; /** Set only when the server answered. */ remote?: boolean }

const namesRemote = (m: { remote_host?: unknown; remote_model?: unknown }): boolean => Boolean(m.remote_host || m.remote_model);

/** Either test of t/3858#2 makes a model remote; with neither, it is local only if /api/show answered. */
function isRemoteModel(tag: OllamaTagsEntry, show: OllamaShowInfo): boolean | null {
  if (/[:-]cloud$/i.test(tag.name) || namesRemote(tag)) return true;
  return show.remote ?? null;
}

/** /api/show for `name`. A failure is a per-model gap, not an error: the model keeps the default window and, with no
 *  capabilities known, is kept (see listOllamaModels). */
async function ollamaShow(base: string, name: string, fetchFn: FetchFn): Promise<OllamaShowInfo> {
  try {
    const res = capReply(await fetchFn(`${base}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name }),
      signal: AbortSignal.timeout(OLLAMA_SHOW_TIMEOUT_MS),
    }), OLLAMA_MAX_LIST_BYTES);
    if (!res.ok) return {};
    const body = await res.json() as { model_info?: Record<string, unknown>; capabilities?: unknown; remote_host?: unknown; remote_model?: unknown };
    const info = body.model_info ?? {};
    const key = Object.keys(info).find((k) => k.endsWith('.context_length'));
    const n = key === undefined ? undefined : info[key];
    const caps = Array.isArray(body.capabilities) && body.capabilities.every((c) => typeof c === 'string') ? body.capabilities as string[] : undefined;
    return { ...(typeof n === 'number' && n > 0 ? { numCtx: n } : {}), ...(caps ? { capabilities: caps } : {}), remote: namesRemote(body) };
  } catch (e) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'model-discovery', level: 'warn', message: `Ollama /api/show failed for ${name} at ${base}: ${errorMessage(e)}; the model keeps the default context window` });
    return {};
  }
}

/**
 * The models on the Ollama server at `baseUrl`: GET {baseUrl}/api/tags, plus num_ctx and `capabilities` from /api/show for each (up to
 * 50 models). Models that report capabilities without 'completion' (embedding-only) are left out. THROWS an ActionableError naming the URL when the server is unreachable or answers badly. Never writes
 * ai-models.json (t/1512). A reply that is not an Ollama model list (non-JSON, or JSON with no `models` array) throws a plain SyntaxError.
 */
export async function listOllamaModels(baseUrl: string, fetchFn: FetchFn = fetch): Promise<OllamaModel[]> {
  const base = normalizeOllamaBaseUrl(baseUrl);
  let resp: Response;
  try {
    resp = capReply(await fetchFn(`${base}/api/tags`, { signal: AbortSignal.timeout(OLLAMA_LIST_TIMEOUT_MS) }), OLLAMA_MAX_LIST_BYTES);
  } catch (e) {
    throw new ActionableError({
      goal: 'List the models on an Ollama server',
      problem: `Can't reach Ollama at ${base}: ${errorMessage(e)}`,
      location: 'modelDiscovery.listOllamaModels',
      nextSteps: ['Check the server is running (ollama serve) and the URL is right', 'For another machine, start Ollama with OLLAMA_HOST=0.0.0.0 and allow the port through its firewall'],
    });
  }
  if (!resp.ok) {
    throw new ActionableError({
      goal: 'List the models on an Ollama server',
      problem: `Ollama at ${base} answered /api/tags with HTTP ${resp.status}`,
      location: 'modelDiscovery.listOllamaModels',
      nextSteps: ['Verify the URL points at an Ollama server', 'Check the Ollama version'],
    });
  }
  const json = await resp.json() as { models?: unknown };
  // A reply without a models array is not an Ollama server (`models: []` is a valid empty server). Thrown as a plain SyntaxError, the
  // same class a non-JSON body already surfaces as, so a caller can tell "answered but not Ollama" from "unreachable" (t/1512).
  if (json === null || typeof json !== 'object' || !Array.isArray(json.models)) {
    throw new SyntaxError(`${base}/api/tags answered JSON without a models array: this does not look like an Ollama server`);
  }
  const tags = json.models as OllamaTagsEntry[];
  const shown = await Promise.all(tags.map((m, i) => (i < OLLAMA_SHOW_MAX_MODELS ? ollamaShow(base, m.name, fetchFn) : Promise.resolve<OllamaShowInfo>({}))));
  // A model whose capabilities are reported and do not include 'completion' (an embedding-only model) cannot chat: leave it out.
  // Where the server does not report capabilities (older Ollama) the model is KEPT, never guessed from its name, and one WARN says so.
  const unknownCaps = tags.filter((_, i) => shown[i].capabilities === undefined).map((m) => m.name);
  if (unknownCaps.length > 0) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'model-discovery', level: 'warn', message: `Ollama at ${base} reported no capabilities for ${unknownCaps.length} model(s) (${unknownCaps.slice(0, 5).join(', ')}${unknownCaps.length > 5 ? ', ...' : ''}); kept in the list, so an embedding-only model among them would be offered` });
  }
  const chat = tags.map((m, i) => ({ m, i })).filter(({ i }) => shown[i].capabilities === undefined || shown[i].capabilities!.includes('completion'));
  return chat.map(({ m, i }): OllamaModel => ({
    name: m.name,
    size: m.size ?? 0,
    ...(m.details?.family ? { family: m.details.family } : {}),
    ...(m.details?.parameter_size ? { parameter_size: m.details.parameter_size } : {}),
    ...(m.details?.quantization_level ? { quantization: m.details.quantization_level } : {}),
    ...(shown[i].numCtx !== undefined ? { num_ctx: shown[i].numCtx } : {}),
    ...(shown[i].capabilities?.includes('thinking') ? { thinking: true } : {}),
    remote: isRemoteModel(m, shown[i]),
  }));
}

/** List the models at `baseUrl`, register them in this process's overlay, and return the entries (t/1512). */
export async function discoverOllamaModels(baseUrl: string, fetchFn: FetchFn = fetch): Promise<DynamicModelEntry[]> {
  const models = await listOllamaModels(baseUrl, fetchFn);
  const entries = registerDynamicModels('ollama', models, { baseUrl });
  // The picker label carries the size info the old registry-entry path showed.
  return entries.map((e, i) => {
    const m = models[i];
    const label = `${m.name}${m.parameter_size ? ` (${m.parameter_size})` : ''}${m.quantization ? ` ${m.quantization}` : ''}`;
    return { ...e, label };
  });
}

/** The legacy local-server listing as ai-models.json-shaped entries, for the refresh orchestrator below (default URL only). */
export async function discoverOllamaRegistryEntries(): Promise<ModelEntry[]> {
  const models = await listOllamaModels(OLLAMA_DEFAULT_BASE_URL);
  return models.map(m => {
    const friendlyId = 'ollama-' + m.name
      .replace(/:/g, '-')
      .replace(/[^a-z0-9.-]/gi, '-')
      .toLowerCase();
    const sizeInfo = m.parameter_size ? ` (${m.parameter_size})` : '';
    const quantInfo = m.quantization ? ` ${m.quantization}` : '';
    return { id: friendlyId, apiModelId: m.name, label: `${m.name}${sizeInfo}${quantInfo}`, backend: 'ollama' };
  });
}

// ── Main refresh orchestrator ──────────────────────────────────────────────────

function recordError(err: unknown): void {
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'model-discovery',
    level: 'error',
    message: 'Operation failed',
    error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
  });
}

/**
 * Where a backend's model list came from this run (t/3553, SO e/263#2 cond 2):
 *   - `catalog`: the vendor's authoritative listing, the only source that may drive a drop;
 *   - `probe`: a non-authoritative fallback (Claude's candidate probe), additive only;
 *   - `existing`: discovery failed or had no key, so the registry's own entries were returned unchanged.
 */
export type CatalogSource = 'catalog' | 'probe' | 'existing';

async function discoverBackend(
  backendId: string,
  config: AIModelsConfig,
  deps: ModelDiscoveryDeps,
  catalogOnly = false,
): Promise<{ models: ModelEntry[]; result: BackendResult; source: CatalogSource; listed?: ReadonlySet<string>; keptMissing?: ModelEntry[] }> {
  const existing = () => config.models.filter(m => m.backend === backendId);
  if (backendId === 'ollama') {
    try {
      const local = await discoverOllamaRegistryEntries();
      console.log(`[ModelDiscovery] Ollama: discovered ${local.length} local models`);
      // t/3005: the registry is shared, this list is one machine's. A model missing here is kept, never removed.
      const localIds = new Set(local.map(m => m.id));
      const keptMissing = existing().filter(m => !localIds.has(m.id));
      return { models: [...local, ...keptMissing], result: { ok: true, count: local.length }, source: 'catalog', keptMissing };
    } catch (err) {
      recordError(err);
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`[ModelDiscovery] Ollama not available: ${msg}`);
      return { models: existing(), result: { ok: false, count: 0, error: msg }, source: 'existing' };
    }
  }

  // A LISTING loop (SO e/284#20, C1): only AI_API_KEY set must read "not configured" for a non-gemini backend,
  // never abort discovery. Soften ONLY the gemini-only refusal, by kind; a foreign-credential refusal propagates.
  let apiKey: string | null;
  try {
    apiKey = deps.loadApiKey(backendId);
  } catch (err) {
    if (!isKeyRoutingRefusal(err, 'AIApiKeyGeminiOnlyRefused')) throw err;
    console.warn(`[ModelDiscovery] ${backendId}: ${LISTING_WARN}; reporting it as not configured`);
    return { models: existing(), result: { ok: false, count: 0, error: listingNotConfiguredHint(backendId) ?? LISTING_WARN }, source: 'existing' };
  }
  if (!apiKey) {
    return { models: existing(), result: { ok: false, count: 0, error: 'No API key configured' }, source: 'existing' };
  }

  const listed = new Set<string>();
  const fromList = async (id: 'openai' | 'moonshot' | 'xai', k: string) => ({ models: await discoverListedModels(id, k, existing(), listed), source: 'catalog' as const });
  const discoverers: Record<string, (key: string) => Promise<{ models: ModelEntry[]; source: 'catalog' | 'probe' }>> = {
    openai: (k) => fromList('openai', k),
    moonshot: (k) => fromList('moonshot', k),
    xai: (k) => fromList('xai', k),
    gemini: async (k) => ({ models: await discoverGeminiModels(k, listed), source: 'catalog' }),
    claude: (k) => discoverClaudeCatalog(k, !catalogOnly, listed),
    groq: async (k) => ({ models: await discoverGroqModels(k, listed), source: 'catalog' }),
    deepseek: async (k) => ({ models: await discoverDeepSeekModels(k, listed), source: 'catalog' }),
  };

  const discover = discoverers[backendId];
  if (!discover) {
    return { models: existing(), result: { ok: false, count: 0, error: `Unknown backend: ${backendId}` }, source: 'existing' };
  }
  assertKeyForBackend(apiKey, backendId, 'discovery'); // t/4105 C5: a direct send that bypasses callProvider, so the foreign-key guard runs here

  try {
    const { models, source } = await discover(apiKey);
    if (backendId === 'claude' && models.length === 0) {
      return { models: existing(), result: { ok: false, count: 0, error: 'No valid models found via probing — kept existing' }, source: 'existing' };
    }
    console.log(`[ModelDiscovery] ${backendId}: discovered ${models.length} models (${source})`);
    return { models, result: { ok: true, count: models.length }, source, ...(source === 'catalog' ? { listed } : {}) };
  } catch (error) {
    const err = withoutKey(error, apiKey);
    recordError(err);
    const msg = err.message;
    console.error(`[ModelDiscovery] ${backendId} error:`, msg);
    return { models: existing(), result: { ok: false, count: 0, error: msg }, source: 'existing' };
  }
}

/**
 * The vendor backends a refresh lists, each needing its own key: hosts load exactly these (t/3684). A backend absent
 * from this set and from ollama is never probed, and its entries survive untouched (mergeDiscoveredModels).
 */
export const KEYED_DISCOVERY_BACKENDS = ['gemini', 'claude', 'groq', 'openai', 'deepseek', 'moonshot', 'xai'] as const;
const ALL_BACKENDS = [...KEYED_DISCOVERY_BACKENDS, 'ollama'] as const;

/**
 * Merge a refresh's discovered models into the registry. TWO modes with DIFFERENT de-listing policy —
 * the mode is a deliberate choice, not an implementation detail (TL p/342#306).
 *
 * REPLACE (default): probed backends are regenerated from the live catalog (which only knows
 * `{id,apiModelId,label,backend}`); non-probed backends survive untouched (t/1711 — the Z.AI-outage
 * fix). For a discovered model whose `id` still exists, SPREAD-preserve the prior entry's curated
 * fields — `{ ...prior, ...discovered }` — so the live catalog wins on id/apiModelId/label/backend but
 * curated extras (`picker`, `minTimeoutMs` [t/3518 floors], `fixedTemperature`, and any FUTURE one)
 * carry over. Spread, NOT a field allowlist (TL p/342#300): a curated field added later is safe by
 * construction — an allowlist would silently drop the next one with `verify:config` fully green (the
 * extras are unreferenced). **De-listing policy:** a model absent from `discovered` DROPS — this is the
 * mode's automatic de-listing path, and it demands an explicit-removal review, since a partial/rate-
 * limited catalog would otherwise delete a chunk of the registry while every gate stays green (t/3551
 * guardrail 1). #2300 protects the surviving models' FIELDS; this mode still governs their EXISTENCE.
 *
 * ADDITIVE (`additive=true`, t/3551 decision 2): keep EVERY existing entry as-is and append only
 * discovered ids not already present. Surfaces newly-released models (the user-facing goal) while
 * making it structurally impossible to drop a model, break a fallbackChain, or dangle a default.
 * **De-listing policy:** NOTHING is ever removed — additive-only DELIBERATELY REMOVES the automatic
 * de-listing path above. So in this mode de-listing is a MANUAL, explicit-review decision (there is no
 * automatic path); the drop policy for a full replace-and-prune refresh is tracked separately in t/3553.
 */
export function mergeDiscoveredModels(
  existing: ModelEntry[],
  discovered: ModelEntry[],
  probed: ReadonlySet<string>,
  additive = false,
  /** t/3872: ids kept though the vendor no longer lists them, for past debates' names and prices. */
  retired: ReadonlySet<string> = new Set(),
): ModelEntry[] {
  if (additive) {
    const existingIds = new Set(existing.map(m => m.id));
    return [...existing, ...discovered.filter(m => !existingIds.has(m.id))];
  }
  const preserved = existing.filter(m => !probed.has(m.backend));
  const priorById = new Map(existing.map(m => [m.id, m]));
  const merged = discovered.map(m => {
    const prior = priorById.get(m.id);
    return prior ? { ...prior, ...m } : m;
  });
  const listed = new Set(merged.map(m => m.id));
  const kept = existing.filter(m => probed.has(m.backend) && retired.has(m.id) && !listed.has(m.id));
  return [...preserved, ...merged, ...kept];
}

/** An explicit sign-off for one proposal (t/3553; CL p/742#3: who, why, the exact proposal, old→new per slot). */
export interface RefreshAccept {
  /** The exact `proposal` a dry run (or a refused refresh) returned. */
  proposal: Proposal;
  /** The display name the person typed. */
  approvedBy: string;
  reason: string;
  /**
   * HOST-SET (t/4160): the authenticated identity, filled in by the host from its own session (the server's signed-in
   * user, the desktop app's identity), never taken from the client. The bridge contract (`RefreshModelsRequest`) picks
   * only `proposal`, `approvedBy` and `reason`. An accept without it is refused as `no-principal`.
   */
  principal: string;
  /** HOST-SET, desktop only (t/4160): the OS account the app runs as, recorded beside the typed name. */
  osUser?: string;
}

/**
 * The durable record of one accepted proposal (t/4160; TL t/4031#2 adjustment 3). Appended to `ai-models.json`
 * `signoffs` in the same write as the change, so a change never lands without its record.
 */
export interface SignoffRecord {
  principal: string;
  approvedBy: string;
  osUser?: string;
  reason: string;
  proposalHash: string;
  /** The catalog the accept re-derived the proposal against (the one written). */
  catalogFingerprint: string;
  /**
   * The catalog the person reviewed. It can differ from `catalogFingerprint`: an accept is checked by proposal hash
   * only, so an unrelated catalog change between review and accept doesn't fail it (SO e/263#4; TL t/4160, option b).
   */
  reviewedCatalogFingerprint: string;
  at: string;
  slots: string[];
  calibrationEpoch: boolean;
  /** The model-list writes this accept covered (t/3005). Absent on records written before. */
  addedIds?: string[];
  removedIds?: string[];
  apiModelIdChanges?: ProposedModels['apiModelIdChanges'];
  labelChanges?: ProposedModels['labelChanges'];
}

export interface RefreshOptions {
  /** Additive-only: add newly-discovered ids, drop nothing (t/3551 decision 2). */
  additive?: boolean;
  /** Backends to NOT probe this run — a transient skip; their existing models are preserved untouched.
   *  Distinct from zai and azure, which are never listed. */
  skipBackends?: readonly string[];
  /** Compute and report the outcome (proposal, pinned candidates, refusals) but never write (t/3553). */
  dryRun?: boolean;
  /** Apply exactly this proposal. Refused as `proposal-changed` if the recomputed one differs (t/3553). */
  accept?: RefreshAccept;
  /**
   * Read vendor catalogs only (t/4159): never fall back to Claude's candidate probe, which sends paid
   * /v1/messages requests. A backend whose catalog can't be read is reported as not discovered instead.
   */
  catalogOnly?: boolean;
}

/** Why a refresh did not write (t/3553). `invalid` is the t/2039 guard; the rest are the drop policy's. */
export type RefreshRefusal =
  | { reason: 'suspected-partial-catalog'; backends: PartialCatalog[] }
  | { reason: 'code-referenced-absent'; absent: CodeReferencedAbsence[] }
  | { reason: 'proposal-required'; proposal: Proposal }
  | { reason: 'needs-human'; proposal: Proposal; unresolved: string[] }
  | { reason: 'cross-family'; proposal: Proposal; slots: string[] }
  | { reason: 'proposal-changed'; accepted: Proposal; recomputed: Proposal; diff: ReturnType<typeof diffProposals> }
  | { reason: 'no-principal' }
  | { reason: 'invalid'; dangling: string[]; chainless: string[] };

const describeProposal = (p: Proposal): string => {
  const slots = p.changes.length > 0 ? `: ${p.changes.map(c => c.slot).join(', ')}` : '';
  return `${p.changes.length} selection slot(s)${slots}; models: ${p.addedIds.length} added, ${p.removedIds.length} removed, ${p.apiModelIdChanges.length} re-pointed, ${p.labelChanges.length} relabelled`;
};

const refusalText = (r: RefreshRefusal): string => {
  switch (r.reason) {
    case 'suspected-partial-catalog':
      return `suspected partial catalog: ${r.backends.map(b => `${b.backend} lists ${b.vendorListed} of ${b.registered} registered (would drop ${b.wouldDrop})`).join('; ')}. Nothing was proposed; retry later.`;
    case 'code-referenced-absent':
      return `the vendor no longer lists ${r.absent.length} model(s) that code still names: ${r.absent.map(a => `${a.id} (${a.backend})`).join(', ')}. No proposal can fix this. Update the code that names them, regenerate with \`npm run gen:code-referenced-models\`, then refresh again.`;
    case 'proposal-required':
      return `this refresh would change ${describeProposal(r.proposal)}. Review the proposal and accept it explicitly.`;
    case 'cross-family':
      return `the proposal would move ${r.slots.join(', ')} to a different model family, which a refresh never does (CL p/742#3). A human must choose.`;
    case 'needs-human': {
      const from = new Map(r.proposal.changes.map(c => [c.slot, c.from]));
      const listed = r.unresolved.map(s => `${s} (${JSON.stringify(from.get(s))})`).join(', ');
      return `${r.unresolved.length} slot(s) have no same-family successor and need a manual choice: ${listed}.`;
    }
    case 'proposal-changed':
      return `the catalog moved since the proposal was made. It would now change ${describeProposal(r.recomputed)}. Review the new proposal.`;
    case 'no-principal':
      return 'an accept must carry the authenticated principal, set by the host (t/4160). Nothing was refreshed.';
    case 'invalid':
      return `the refreshed registry is invalid (${[...(r.dangling.length ? [`dangling refs: ${r.dangling.join(', ')}`] : []), ...r.chainless].join(' | ')}).`;
  }
};

function refuse(result: RefreshResult, refusal: RefreshRefusal): RefreshResult {
  result.written = false;
  result.refusal = refusal;
  result.configWarning = `Refused to write ai-models.json — ${refusalText(refusal)} The existing file is unchanged.`;
  console.warn(`[ModelDiscovery] REFUSED write: ${result.configWarning}`);
  // t/2039#3: a refused write is surfaced in the flight recorder too, ids/backends only, no secrets.
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'model-discovery-refresh',
    level: 'warn',
    message: result.configWarning,
    data: {
      refusal: refusal.reason,
      ...(refusal.reason === 'invalid' ? { dangling: refusal.dangling, chainless: refusal.chainless } : {}),
      ...(refusal.reason === 'code-referenced-absent' ? { absent: refusal.absent } : {}),
    },
  });
  return result;
}

/** An accept is recorded under a host-set identity (t/4160); without one, it is refused before any vendor call. */
const lacksPrincipal = (opts: RefreshOptions): boolean => opts.accept !== undefined && !opts.accept.principal?.trim();

/** Registered ids whose apiModelId an authoritative catalog's raw listing no longer contains (t/4199). */
function delistedIds(models: readonly ModelEntry[], authoritative: readonly { backend: string; listed?: ReadonlySet<string> }[]): string[] {
  const listedBy = new Map<string, ReadonlySet<string>>();
  for (const d of authoritative) if (d.listed) listedBy.set(d.backend, d.listed);
  return models.filter(m => listedBy.has(m.backend) && !listedBy.get(m.backend)!.has(m.apiModelId)).map(m => m.id);
}

/** Fallback-Path Logging: a probe-sourced backend's catalog wasn't authoritative, so it can only gain models. */
function warnProbeSourced(discovered: readonly { backend: string; models: ModelEntry[]; source: CatalogSource }[]): void {
  for (const d of discovered.filter(x => x.source === 'probe')) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'model-discovery-refresh', level: 'warn',
      message: `${d.backend}: model list came from the candidate probe, not the vendor catalog — additive only this run (no drops, no proposal).`,
      data: { backend: d.backend, listed: d.models.length },
    });
  }
}

type Discovered = Listing & { source: CatalogSource };

/** Probe every backend not skipped this run, recording each outcome on `result`. */
async function discoverAll(
  config: AIModelsConfig,
  deps: ModelDiscoveryDeps,
  opts: RefreshOptions,
  result: RefreshResult,
): Promise<{ discovered: Discovered[]; keptMissing: ModelEntry[] }> {
  const skip = new Set(opts.skipBackends ?? []);
  const discovered: Discovered[] = [];
  const keptMissing: ModelEntry[] = [];
  for (const backendId of ALL_BACKENDS) {
    if (skip.has(backendId)) {
      // Not probed this run → treated as non-probed so its existing models survive untouched.
      result[backendId] = { ok: false, count: 0, error: 'skipped this run' };
      continue;
    }
    const discovery = await discoverBackend(backendId, config, deps, opts.catalogOnly);
    discovered.push({ backend: backendId, models: discovery.models, source: discovery.source, listed: discovery.listed });
    keptMissing.push(...discovery.keptMissing ?? []);
    result[backendId] = discovery.result;
  }
  return { discovered, keptMissing };
}

/**
 * Refresh the model registry from the vendor catalogs. Replace mode (the default) curates each authoritative
 * catalog to the latest model per family, keeps every pinned (referenced) model the vendor still lists, and never
 * moves a selection surface on its own: anything that would change a default or debate tier, or re-point or empty a
 * chain, is returned as a proposal and written only through `opts.accept`. Design and conditions: t/3553#6.
 */
export async function refreshAIModels(deps: ModelDiscoveryDeps, opts: RefreshOptions = {}): Promise<RefreshResult> {
  const config = loadModelConfig(deps.repoRoot);
  const result: RefreshResult = {
    gemini:   { ok: false, count: 0 },
    claude:   { ok: false, count: 0 },
    groq:     { ok: false, count: 0 },
    openai:   { ok: false, count: 0 },
    deepseek: { ok: false, count: 0 },
    moonshot: { ok: false, count: 0 },
    xai:      { ok: false, count: 0 },
    zai:      { ok: false, count: 0 },
    ollama:   { ok: false, count: 0 },
    totalModels: 0,
    written: false,
    prunedChains: [],
    alreadyRegistered: [],
  };

  if (lacksPrincipal(opts)) return refuse(result, { reason: 'no-principal' });

  const { discovered: offered, keptMissing } = await discoverAll(config, deps, opts, result);
  const isIgnored = ignoredMatcher(config.ignoredModels, config.models);
  const discovered = offered.map(d => {
    const { models, matches } = asRegistered(d.models, config.models);
    result.alreadyRegistered!.push(...matches);
    // Dropped before curation, so an ignored newest model doesn't take its family's place (t/3378).
    return { ...d, models: withoutIgnored(d.backend, models, config.models, isIgnored) };
  });
  result.catalogSources = Object.fromEntries(discovered.map(d => [d.backend, d.source]));

  // Z.AI is never listed (t/3682): say so, and count the hand-kept entries. "manually curated" keeps the Settings
  // panel from showing it as a failure.
  result.zai = {
    ok: false,
    count: config.models.filter(m => m.backend === 'zai').length,
    error: 'Z.AI offers no model list: its entries are manually curated and stay as they are',
  };

  if (opts.additive) {
    // Additive (t/3551 decision 2): keep every entry, append new ids. Nothing can dangle or move.
    const probed = new Set(discovered.map(d => d.backend));
    const before = config.models;
    config.models = mergeDiscoveredModels(before, discovered.flatMap(d => d.models), probed, true);
    result.modelChanges = describeModelChanges(before, config.models, new Map(), keptMissing);
    result.proposal = buildProposal(discovered.filter(d => d.source === 'catalog'), [], result.modelChanges);
    return writeModelsOnly(deps, config, result, opts, []);
  }

  // ── 1. Partial-catalog check, BEFORE curation (TL t/3553#5 cond 1; SO e/263#2 baseline) ─────────────
  const authoritative = discovered.filter(d => d.source === 'catalog');
  // Ollama is left out: a refresh never removes its models (t/3005), and an empty local server is normal.
  const partial = authoritative
    .filter(d => d.backend !== 'ollama')
    .map(d => partialCatalog(d.backend, config.models.filter(m => m.backend === d.backend).map(m => m.id), vendorIds(d, config.models)))
    .filter((p): p is PartialCatalog => p !== null);
  if (partial.length > 0) return refuse(result, { reason: 'suspected-partial-catalog', backends: partial });

  // ── 1b. A model code still names is gone from its vendor: refuse, no proposal (e/271#12 item 2) ──────
  // After the partial check, so a mass absence still reads as an outage (SO e/271 cond 1).
  const codeReferenced = deps.codeReferencedIds ?? codeReferencedModels.ids;
  const absent = codeReferencedAbsent(codeReferenced, config.models, new Map(authoritative.map(d => [d.backend, vendorIds(d, config.models)])));
  if (absent.length > 0) return refuse(result, { reason: 'code-referenced-absent', absent });

  // ── 2. Curate authoritative catalogs; a probe is additive only (SO e/263#2 cond 2) ─────────────────
  const pinned = referenceSlots(config, codeReferenced);
  const curated: ModelEntry[] = [];
  const pinnedCandidates: PinnedCandidate[] = [];
  for (const d of authoritative) {
    const { kept, pinnedCandidates: pc } = curateByFamily(d.models, pinned);
    curated.push(...kept);
    pinnedCandidates.push(...pc);
  }
  curated.push(...heldEntries(authoritative, config.models, pinned));
  warnProbeSourced(discovered);
  result.pinnedCandidates = pinnedCandidates;

  // `existing` and probe-sourced backends are non-probed for the replace merge, so they survive untouched;
  // probe-sourced ids are then appended additively.
  const replaced = mergeDiscoveredModels(config.models, curated, new Set(authoritative.map(d => d.backend)), false,
    new Set(Object.keys(config.retiredModels ?? {})));
  const merged = mergeDiscoveredModels(replaced, discovered.filter(d => d.source === 'probe').flatMap(d => d.models), new Set(), true);
  const mergedIds = new Set(merged.map(m => m.id));
  const removed = config.models.filter(m => !mergedIds.has(m.id));
  result.removedModels = removed.map(m => m.id);
  result.delistedModels = delistedIds(config.models, authoritative);
  const registeredApiIds = new Set(config.models.map(m => m.apiModelId));
  result.unplacedModels = authoritative.filter(d => d.backend === 'gemini').flatMap(d => unplacedGeminiIds(d.listed)).filter(id => !registeredApiIds.has(id) && !isIgnored('gemini', id)).sort();
  const listedByBackend = new Map(authoritative.flatMap(d => (d.listed ? [[d.backend, d.listed] as const] : [])));
  result.modelChanges = describeModelChanges(config.models, merged, listedByBackend, keptMissing);
  config.models = merged;

  // ── 3. Proposal: every selection-surface change, never applied on its own (TL t/3553#1, CL #2) ───────
  const { changes, autoPrunes } = computeProposal(config, removed);
  const proposal = buildProposal(authoritative, changes, result.modelChanges);
  result.proposal = proposal;

  // A dead target in a chain that stays non-empty is already a no-op: pruning it stays automatic, and logged.
  const changedSlots = new Set(changes.map(c => c.slot));
  result.prunedChains = pruneChains(config, changedSlots, id => mergedIds.has(id) || KNOWN_VERBATIM.has(id));

  // t/3005: an accept is checked and signed off even when no slot changes.
  if (changes.length === 0) return writeModelsOnly(deps, config, result, opts, autoPrunes);

  // CL p/742#3 enforced, not assumed: a default or tier never changes family through refresh (TL review of #2984).
  const crossFamily = crossFamilyChanges(changes, removed, merged);
  if (crossFamily.length > 0) return refuse(result, { reason: 'cross-family', proposal, slots: crossFamily });

  const unresolved = changes.filter(c => c.to === null).map(c => c.slot);
  if (!opts.accept) {
    return refuse(result, unresolved.length > 0
      ? { reason: 'needs-human', proposal, unresolved }
      : { reason: 'proposal-required', proposal });
  }
  // ── 4. Accept: only the exact proposal, recomputed now (TL t/3553#5 cond 2; SO e/263#4) ─────────────
  // Compared by hash only, not catalogFingerprint: identical changes are exactly what today's catalog proposes, and
  // an unrelated catalog change must not fail an accept (SO e/263#4). Both fingerprints go in the sign-off (TL t/4160).
  return writeAccepted(deps, config, result, opts, autoPrunes, opts.accept);
}

/** Drop dead targets from the chains that are not proposal slots, and report what was dropped. */
function pruneChains(config: AIModelsConfig, changedSlots: ReadonlySet<string>, resolves: (id: string) => boolean): PrunedChain[] {
  const pruned: PrunedChain[] = [];
  for (const [key, chain] of Object.entries(config.fallbackChains ?? {})) {
    if (changedSlots.has(`fallbackChains[${key}]`)) continue;
    const dead = chain.filter(id => !resolves(id));
    if (dead.length === 0) continue;
    pruned.push({ chain: key, removed: dead });
    config.fallbackChains![key] = chain.filter(resolves);
  }
  return pruned;
}

function buildProposal(authoritative: readonly Listing[], changes: Proposal['changes'], modelChanges: ModelChanges): Proposal {
  const bound = { changes, ...proposedModels(modelChanges) };
  return {
    catalogFingerprint: catalogFingerprint(Object.fromEntries(authoritative.map(d => [d.backend, d.models.map(m => m.id)]))),
    hash: proposalHash(bound, modelChanges.added),
    ...bound,
  };
}

/** No slot changes. A change to the model list is still written only on an accept (t/3005#3). */
function writeModelsOnly(deps: ModelDiscoveryDeps, config: AIModelsConfig, result: RefreshResult, opts: RefreshOptions, autoPrunes: string[]): RefreshResult {
  if (opts.accept) return writeAccepted(deps, config, result, opts, autoPrunes, opts.accept);
  const proposal = result.proposal!;
  if (!opts.dryRun && hasModelChanges(proposal)) return refuse(result, { reason: 'proposal-required', proposal });
  return guardAndWrite(deps, config, result, opts, autoPrunes, undefined);
}

/** Write an accept, but only of the exact proposal recomputed now (`result.proposal`). */
function writeAccepted(
  deps: ModelDiscoveryDeps,
  config: AIModelsConfig,
  result: RefreshResult,
  opts: RefreshOptions,
  autoPrunes: string[],
  accept: RefreshAccept,
): RefreshResult {
  const proposal = result.proposal!;
  const accepted = accept.proposal;
  // The accepted lists are rehashed too: a client can't send one hash and different lists into the sign-off.
  if (accepted.hash !== proposal.hash || proposalHash(accepted, result.modelChanges!.added) !== accepted.hash) {
    return refuse(result, { reason: 'proposal-changed', accepted, recomputed: proposal, diff: diffProposals(accepted.changes, proposal.changes) });
  }
  const unresolved = proposal.changes.filter(c => c.to === null).map(c => c.slot);
  if (unresolved.length > 0) return refuse(result, { reason: 'needs-human', proposal, unresolved });
  applyProposal(config, proposal.changes);
  const hidden = placeInPicker(config, proposal.addedIds);
  const notes = hidden.length > 0 ? [...autoPrunes, hiddenModelsNote(hidden)] : autoPrunes;
  return guardAndWrite(deps, config, result, opts, notes, accept);
}

/** Build the durable sign-off for an accepted proposal (t/4160). */
function signoffRecord(accept: RefreshAccept, proposal: Proposal, at: string): SignoffRecord {
  const slots = proposal.changes.map(c => `${c.slot}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)} (family ${c.family ?? 'none'}, ${c.reason ?? 'vendor-absent'})`);
  // A changed default or debate tier starts a calibration epoch (CL p/742#3).
  const calibrationEpoch = proposal.changes.some(c => c.slot.startsWith('defaults.') || c.slot.startsWith('debateTiers.'));
  return {
    principal: accept.principal,
    approvedBy: accept.approvedBy,
    ...(accept.osUser ? { osUser: accept.osUser } : {}),
    reason: accept.reason,
    proposalHash: proposal.hash,
    catalogFingerprint: proposal.catalogFingerprint,
    reviewedCatalogFingerprint: accept.proposal.catalogFingerprint,
    at,
    slots,
    calibrationEpoch,
    addedIds: proposal.addedIds,
    removedIds: proposal.removedIds,
    apiModelIdChanges: proposal.apiModelIdChanges,
    labelChanges: proposal.labelChanges,
  };
}

/**
 * The t/2039 validate-before-write guard, then the write. Every path goes through here, an accepted proposal
 * included (TL t/3553#5 cond 3): accepting can never persist a registry the invariants reject.
 */
function guardAndWrite(
  deps: ModelDiscoveryDeps,
  config: AIModelsConfig,
  result: RefreshResult,
  opts: RefreshOptions,
  autoPrunes: string[],
  accept: RefreshAccept | undefined,
): RefreshResult {
  result.totalModels = config.models.length;
  // Run the invariants IN-PROCESS on the final registry (TL t/2038#1: the pure invariant fns, NOT a shell-out
  // to the verify:config runner, which gates the committed file in CI). If anything dangles or a live
  // non-exempt default is chain-less, REFUSE: ai-models.json stays byte-untouched (the t/2038 corruption class).
  const dangling = findDanglingRefs(config);
  const chainless = findChainlessDefaults(config);
  if (dangling.length > 0 || chainless.length > 0) return refuse(result, { reason: 'invalid', dangling, chainless });

  if (opts.dryRun) {
    result.dryRun = true;
    if (autoPrunes.length > 0) result.configWarning = `Dry run, nothing written. Would apply: ${autoPrunes.join('; ')}.`;
    return result;
  }

  // Clean: persist. Bump lastRefreshed only on the write path, so a refused refresh leaves the timestamp alone.
  config.lastRefreshed = new Date().toISOString();
  const signoff = accept ? signoffRecord(accept, result.proposal!, config.lastRefreshed) : undefined;
  // The record goes in the SAME write as the change it approves (t/4160): never a change without its record.
  if (signoff) config.signoffs = [...(config.signoffs ?? []), signoff];
  saveModelConfig(deps.repoRoot, config);
  result.written = true;
  const notes = [...autoPrunes];
  if (accept && signoff) {
    const { slots, calibrationEpoch } = signoff;
    result.signoff = signoff;
    getGlobalRecorder()?.record({
      type: 'system.info', component: 'model-discovery-refresh', level: 'info',
      message: `ai-models.json: accepted proposal ${result.proposal!.hash} by ${accept.approvedBy} [${accept.principal}] (${accept.reason})${calibrationEpoch ? ' — starts a calibration epoch' : ''}`,
      data: { ...result.signoff },
    });
    notes.push(`applied accepted proposal ${result.proposal!.hash} (${slots.length} slot(s))`);
    // TL #2984 review, cond 3 reading: the in-process guard is only half the gate. The other half runs at commit
    // time, so tell whoever ran the refresh.
    notes.push('ai-models.json was written; `npm run verify:config` must pass before you commit it');
  }
  if (notes.length > 0) result.configWarning = `Refresh repaired config before writing: ${notes.join('; ')}.`;
  console.log(`[ModelDiscovery] Saved ${config.models.length} models to ai-models.json`);
  return result;
}
