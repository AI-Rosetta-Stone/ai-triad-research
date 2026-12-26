// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { streamingProse } from './streamingProse'; // t/2484
import { create } from 'zustand';
import type {
  ChatSession,
  ChatSessionSummary,
  ChatMode,
  ChatEntry,
} from '../types/chat';
import { CHAT_MODE_INFO, MODE_CHANGE_KIND } from '../types/chat';
import type { SpeakerId, TaxonomyRef } from '../types/debate';
import type { PovNode, CrossCuttingNode as SituationNode } from '../types/taxonomy';
import { useTaxonomyStore, getStoredModel } from './useTaxonomyStore';
import type { CommunityChat } from './useCommunityStore';
import { extractHttpUrls } from '../../../../lib/url-fetch/extractHttpUrls';
import { mapErrorToUserMessage } from '../utils/errorMessages';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { ActionableError } from '@lib/debate/errors';
import { api } from '@bridge';
import type { UrlContextMetadata } from '@lib/ai-client/index';
import type { TaxonomyContext } from '../utils/taxonomyContext';
import { documentTopic } from '../topic/documentTopic';
import { buildChatTaxonomyTurn, type ChatTurnQuery, type ChatTurnResult } from '../utils/chatTaxonomyTurn';
import { applyTagSelection, checkTagScope } from '@lib/debate/relevanceSelection';
import type { SeatTag, TagSelection } from '@lib/debate/types/session';
import { topicPersona } from '../topic/personas';
import type { PovInfo } from '@lib/debate/types';
import {
  chatSystemPrompt,
  chatOpeningPrompt,
  chatContinuationPrompt,
  CHAT_MODE_TEMPERATURE,
} from '../prompts/chat';
// t/4690, per TL p/864#1: registerRun must be called from the store-level run loop itself, never
// a view effect, so a run survives the view that started it unmounting (the whole point of the
// shell's running signal). Pre-approved call site — see t/4687#1/#3.
import { registerRun } from '../navigation/runningSignal';
import type { RunOutcome } from '../navigation/runningSignal';
import { normalizeSession, type NormalizerContext } from '../utils/chatNormalizer';
import { getNodeLabel } from '../components/debate-workspace/utils';
import { runChatTitleDraft } from './chatTitleRun'; // t/2491
import { campFile, campKeysOf } from './useTaxonomyStore/campFiles'; // t/2674 PR1
import { POV_KEYS } from '@lib/debate/types';
import { nodePovFromIdIn } from '@lib/debate/nodeIdUtils';

function generateId(): string {
  return crypto.randomUUID();
}

function nowISO(): string {
  return new Date().toISOString();
}

/** t/2491: a person's rename. `title` changes as it always did (every reader of it keeps working) and the name is also stored as the chat's `short_title`,
 *  marked 'human-edited', so the generator and the backfill never replace it with an AI title. The model that drafted the old short title no longer applies. */
function renamed(chat: ChatSession, newTitle: string): ChatSession {
  const { title_model: _drafter, ...rest } = chat;
  return { ...rest, title: newTitle, short_title: newTitle, title_provenance: 'human-edited', updated_at: nowISO() };
}

function getConfiguredModel(): string {
  // eslint-disable-next-line @typescript-eslint/no-use-before-define -- store defined below, safe at call-time
  const chatModel = useChatStore.getState().chatModel;
  if (chatModel) return chatModel;
  return getStoredModel();
}

/** t/4774: the chat's chosen temperature, falling back to its mode's default — extracted so the
 *  fallback doesn't add to generateOpening's/sendMessage's own complexity count. */
function resolveChatTemperature(chat: Pick<ChatSession, 'temperature' | 'mode'>): number {
  return chat.temperature ?? CHAT_MODE_TEMPERATURE[chat.mode];
}

/** t/282: normalizer context. Labels resolve through the same lookup the debate Why view uses, so
 *  superseded nodes resolve too; a taxonomy still loading yields no backfill (see chatNormalizer). */
function buildNormalizerContext(): NormalizerContext {
  const taxState = useTaxonomyStore.getState();
  const taxonomyLoaded = campKeysOf(taxState).every(k => campFile(taxState, k) !== null) && taxState.situations !== null;
  return {
    taxonomyLoaded,
    lookupLabel: (nodeId: string) => {
      const label = getNodeLabel(nodeId);
      return label === nodeId ? null : label;
    },
  };
}

function isUrlContextMetadata(payload: unknown): payload is UrlContextMetadata {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Record<string, unknown>;
  if (!Array.isArray(p.urlMetadata)) return false;
  return (p.urlMetadata as unknown[]).every(
    (e) => typeof e === 'object' && e !== null &&
      typeof (e as Record<string, unknown>).retrievedUrl === 'string' &&
      typeof (e as Record<string, unknown>).urlRetrievalStatus === 'string',
  );
}

export async function streamChatWithProgress(
  systemInstruction: string,
  messages: { role: 'user' | 'model'; content: string }[],
  model: string,
  temperature: number,
  activity: string,
  set: (partial: Partial<ChatStore>) => void,
  onChunk: (chunk: string) => void,
  urlContext?: boolean,
  chatSessionId?: string,
): Promise<{ text: string; urlContextMetadata?: UrlContextMetadata; rawFields: Pick<ChatEntry, 'raw_prompt' | 'raw_response'> }> {
  set({ chatActivity: activity, chatStreamingText: null, chatStreamingRaw: '' });
  let urlContextMetadata: UrlContextMetadata | undefined;
  // t/4848: only non-empty raw fields, so the entry spreads them without adding empty keys.
  const rawFields: Pick<ChatEntry, 'raw_prompt' | 'raw_response'> = {};
  const unsubChunk = api.onChatStreamChunk(onChunk);
  const unsubMeta = api.onChatStreamUrlMetadata?.((payload) => {
    if (isUrlContextMetadata(payload)) {
      urlContextMetadata = payload;
      getGlobalRecorder()?.record({
        type: 'chat.url-context-result',
        component: 'chat-store',
        level: 'info',
        message: 'URL context metadata received',
        data: {
          entry_count: payload.urlMetadata.length,
          success_count: payload.urlMetadata.filter(e => e.urlRetrievalStatus === 'SUCCESS').length,
        },
      });
    } else {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'debug', message: 'onChatStreamUrlMetadata payload did not match UrlContextMetadata shape', error: { name: 'TypeError', message: 'Non-conforming url-context metadata', stack: '' } });
    }
  });
  // t/4848: subscribe to generation context for raw prompt and response
  if (!api.onChatStreamGenerationContext) {
    // t/169: a bridge without the listener records no raw fields, so the How panel stays empty. Say so.
    getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'warn', message: 'WARN: api.onChatStreamGenerationContext is unavailable; this answer will have no raw_prompt/raw_response for the How panel', error: { name: 'MissingBridgeMethod', message: 'onChatStreamGenerationContext is undefined', stack: '' } });
  }
  const unsubGenContext = api.onChatStreamGenerationContext?.((context) => {
    if (context.raw_prompt) rawFields.raw_prompt = context.raw_prompt;
    if (context.raw_response) rawFields.raw_response = context.raw_response;
  });
  try {
    const text = await api.startChatStream(systemInstruction, messages, model, temperature, urlContext, chatSessionId ? { chatSessionId } : undefined);
    return { text, urlContextMetadata, rawFields };
  } finally {
    unsubChunk();
    unsubMeta?.();
    unsubGenContext?.();
    set({ chatStreamingText: null, chatStreamingRaw: '', chatActivity: null });
  }
}


/** The soul the chat's POVer speaks as: the tag soul when the chat is tagged (spec §1: it replaces the POV
 *  soul), else the base soul. Browser-safe tagSoulRegistry, never soulDocLoader. Throws if the tag has no
 *  soul, so a tagged chat never silently speaks in the base voice (t/3995). */
export function chatSoul(chat: Pick<ChatSession, 'pover' | 'pov_tag' | 'tag_mode'>): PovInfo {
  return topicPersona(chat.pover, chatTagSelection(chat)).soul;
}

/** The chat's tag selection, or undefined when untagged (t/3995). */
export function chatTagSelection(chat: Pick<ChatSession, 'pov_tag' | 'tag_mode'>): TagSelection | undefined {
  return chat.pov_tag && chat.tag_mode ? { tag: chat.pov_tag, mode: chat.tag_mode } : undefined;
}

/** The taxonomy a chat is given. Chat has no relevance ranking: every POV node is sent, except that a
 *  Scope-tagged chat is given only its tagged nodes (t/3995). Prioritize keeps every node; its ordering is
 *  applied by the chat turn builder (t/3996). */
function getTaxonomyContext(pov: string, chat: Pick<ChatSession, 'id' | 'pov_tag' | 'tag_mode'>): TaxonomyContext {
  const state = useTaxonomyStore.getState();
  const povFile = campFile(state, pov);
  const povNodes: PovNode[] = povFile?.nodes ?? [];
  const situationNodes: SituationNode[] = state.situations?.nodes ?? [];
  const tagSelection = chatTagSelection(chat);
  if (tagSelection?.mode === 'scope') {
    const { inScope, excluded, sufficient } = checkTagScope(povNodes, tagSelection);
    // Setup refuses a Scope tag below the minimum (t/3959), but tags can change after a chat starts. Per
    // TL t/3957#7 B(b), run time narrows only: WARN and continue with the scoped set, never widen or throw.
    if (!sufficient) {
      getGlobalRecorder()?.record({
        type: 'state.change', component: 'chat-store', level: 'warn',
        message: 'Scope-tagged chat is below the tag minimum; continuing with the scoped nodes only',
        data: { chat_session_id: chat.id, pov, tag: tagSelection.tag, in_scope: inScope.length, excluded: excluded.length },
      });
    }
    return { povNodes: inScope, situationNodes };
  }
  return { povNodes, situationNodes };
}

/** t/2450: the in-chat 'Mode changed to X' marker is for the reader, not the model: it is kept out of every prompt and every prior-claims list. */
const isModeChangeMarker = (e: ChatEntry): boolean => e.metadata?.kind === MODE_CHANGE_KIND;

/** The taxonomy block for a chat turn (t/348): per-turn relevance selection, the 12-node and 4-situation
 *  caps, statements instead of descriptions, and the trace. See utils/chatTaxonomyTurn.ts. */
/** The POVer's most recent turn text, for the selection query. */
function lastPoverText(transcript: ChatEntry[]): string {
  // t/2450 (Quality on #7804): the mode-change marker is a system entry too: it must never be the 'POVer text' the per-turn selection query is built from.
  return [...transcript].reverse().find(e => e.speaker !== 'user' && !isModeChangeMarker(e))?.content ?? '';
}

async function chatTaxonomyTurnFor(
  pov: string,
  chat: Pick<ChatSession, 'id' | 'pov_tag' | 'tag_mode' | 'topic' | 'transcript'>,
  lastUserMessage: string,
): Promise<ChatTurnResult> {
  const query: ChatTurnQuery = { topic: chat.topic, previousPoverText: lastPoverText(chat.transcript), lastUserMessage };
  const ctx = getTaxonomyContext(pov, chat);
  const tagSelection = chatTagSelection(chat);
  // Setup refuses a Prioritize tag with no tagged nodes (t/3959), but tags can change after a chat starts.
  if (tagSelection?.mode === 'prioritize' && applyTagSelection(ctx.povNodes, tagSelection).boostIds.length === 0) {
    getGlobalRecorder()?.record({
      type: 'state.change', component: 'chat-store', level: 'warn',
      message: 'Prioritize-tagged chat has no tagged nodes left; nothing is ordered first',
      data: { chat_session_id: chat.id, pov, tag: tagSelection.tag },
    });
  }
  // An anonymous session is refused by the statement route in advance (TL p/10#250): it is not called, and labels are used.
  // A failed check counts as available: the route is tried, and a failure there falls back to labels with a WARN (CL p/166#45).
  const statementsAvailable = !(await api.checkAnonymousSession().catch(() => false));
  return buildChatTaxonomyTurn(
    { pov: pov as 'accelerationist' | 'safetyist' | 'skeptic', ctx, camps: documentTopic(), tagSelection, query, statementsAvailable },
    {
      computeQueryVector: (text) => api.computeQueryEmbedding(text),
      fetchRelevantNodes: (payload) => api.fetchRelevantNodes(payload),
      chatSyntheticStatements: (payload) => api.chatSyntheticStatements(payload),
      warn: (message) => {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'warn', message });
      },
    },
  );
}

/** Remove reasoning-model `<think>…</think>` / `<thinking>…</thinking>` blocks that
 *  DeepSeek/Groq prepend before their JSON, so they never leak into user-visible
 *  content (t/2453 — production bug: the raw think dump was rendered in chat). */
function stripThinkingBlocks(text: string): string {
  return text.replace(/<think(?:ing)?[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
}

/** Strips a JSON code fence in any letter case, and any bare fence. */
/** The four parts the chat prompt is built from: both POV files it can cite, the situations, and the policy
 *  registry it can cite (t/490). A chat prompt built before these have loaded drops ids it could have cited. */
function taxonomyPartsLoaded(): boolean {
  const state = useTaxonomyStore.getState();
  return campKeysOf(state).every(k => campFile(state, k) !== null)
    && state.situations !== null && state.policyRegistry !== null;
}

const TAXONOMY_START_GOAL = 'Chat: start a conversation';
/** The chat error text for a failed send. A wait on the taxonomy (t/490) is shown as written, with no prefix:
 *  its copy is complete. Any other failure keeps the prefix. */
export function chatErrorText(err: unknown, prefix: string): string {
  if (err instanceof ActionableError && err.goal === TAXONOMY_START_GOAL) return err.problem;
  return `${prefix}: ${mapErrorToUserMessage(err, { kind: 'ai' })}`;
}

/** Plain copy for the two ways a send can wait on the taxonomy and not start (t/490, Design p/25#115). */
const TAXONOMY_LOAD_FAILED_COPY = "The taxonomy couldn't load, so the chat can't start. Check your connection, then send again.";
const TAXONOMY_STILL_LOADING_COPY = "The taxonomy is still loading, so the chat can't start. Try again in a moment.";

/** An error whose text is shown to the user exactly as written. */
function taxonomyStartError(problem: string, nextSteps: string[]): ActionableError {
  return new ActionableError({ goal: TAXONOMY_START_GOAL, problem, location: 'useChatStore.waitForTaxonomy', nextSteps });
}

/** t/490: resolves once the taxonomy has fully loaded. Starts a load if none is running, rejects if the load fails,
 *  and rejects after timeoutMs, so a send never waits forever. */
export function waitForTaxonomy(timeoutMs = 30_000): Promise<void> {
  if (taxonomyPartsLoaded()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let unsubscribe: () => void = () => undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error): void => {
      clearTimeout(timer);
      unsubscribe();
      if (error) reject(error); else resolve();
    };
    timer = setTimeout(() => finish(taxonomyStartError(TAXONOMY_STILL_LOADING_COPY, ['Try again in a moment'])), timeoutMs);
    unsubscribe = useTaxonomyStore.subscribe(state => {
      if (state.loadError) {
        // The raw loader error goes to the recorder for developers; the user sees the plain copy only (t/490, Design).
        getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'error', message: 'Taxonomy failed to load before the chat could start', error: { name: 'Error', message: state.loadError, stack: undefined } });
        finish(taxonomyStartError(TAXONOMY_LOAD_FAILED_COPY, ['Check your connection', 'Send again']));
      } else if (taxonomyPartsLoaded()) finish();
    });
    const { loading, loadAll } = useTaxonomyStore.getState();
    if (!loading) void loadAll();
  });
}

/** The activity line shown while a chat reply streams. */
function chatActivityLabel(fetchingUrl: boolean, label: string): string {
  return fetchingUrl ? `Fetching page for ${label}…` : `${label} is thinking…`;
}

function stripCodeFences(text: string): string {
  return text.replace(/```json\s*/gi, '').replace(/```/g, '').trim();
}

/** Which parse path produced the reply. Recorded as a WARN for every path except `direct`, so a
 *  dump shows how a reply was read (t/490). */
type ChatParsePath = 'direct' | 'fence' | 'embedded' | 'truncated-salvage' | 'prose';

/** A JSON object (not an array or a scalar), or null. */
function parseObjectStrict(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { /* telemetry — silent by design: this candidate is not JSON, so the caller tries the next one */
    return null;
  }
}

const CONTROL_ESCAPES: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' };

/** t/490 follow-up (t/167#30): models sometimes put literal newlines or other control characters inside a JSON
 *  string value, which JSON.parse rejects ("Bad control character"). Escapes U+0000–U+001F inside string literals
 *  only; text outside strings, and characters already escaped, are left as they are. */
export function escapeControlCharsInStrings(text: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (inString) {
      if (escaped) { escaped = false; out += ch; continue; }
      if (ch === '\\') { escaped = true; out += ch; continue; }
      if (ch === '"') { inString = false; out += ch; continue; }
      const code = ch.charCodeAt(0);
      if (code < 0x20) { out += CONTROL_ESCAPES[ch] ?? `\\u${code.toString(16).padStart(4, '0')}`; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

function parseObject(text: string): Record<string, unknown> | null {
  const strict = parseObjectStrict(text);
  if (strict) return strict;
  const repaired = escapeControlCharsInStrings(text);
  if (repaired === text) return null;
  const object = parseObjectStrict(repaired);
  if (object) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'warn', message: 'WARN: chat reply had raw control characters inside a JSON string; parsed after escaping them' });
  }
  return object;
}

/** The first balanced {...} span that parses, scanning string-aware so braces inside a string don't count. */
function firstEmbeddedObject(text: string): Record<string, unknown> | null {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inString) {
        if (c === '\\') i++;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          const object = parseObject(text.slice(start, i + 1));
          if (object) return object;
          break;
        }
      }
    }
  }
  return null;
}

/** The answer text of a reply cut off before its end: the `response` string, when it closed. */
function salvageResponse(text: string): string | null {
  const match = /"response"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
  if (!match) return null;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch { /* telemetry — silent by design: this candidate is not JSON, so the caller tries the next one */
    return null;
  }
}

/** Finds the reply object in the text, and the path that found it. Tried in order: the whole text, the first
 *  fenced block, the first balanced object. A reply cut off mid-object yields its response text, no refs. */
function readReply(stripped: string): { path: ChatParsePath; object: Record<string, unknown> | null; salvaged?: string } {
  const whole = parseObject(stripCodeFences(stripped));
  if (whole) return { path: 'direct', object: whole };
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(stripped);
  const fencedObject = fenced ? parseObject(fenced[1].trim()) : null;
  if (fencedObject) return { path: 'fence', object: fencedObject };
  const embedded = firstEmbeddedObject(stripped);
  if (embedded) return { path: 'embedded', object: embedded };
  const salvaged = salvageResponse(stripped);
  if (salvaged !== null) return { path: 'truncated-salvage', object: null, salvaged };
  return { path: 'prose', object: null };
}

/** t/490: a taxonomy id is unresolvable only when the part of the taxonomy that would hold it has loaded. Returns
 *  whether that part has loaded, or null for an id whose prefix is not one of the known kinds. */
function holderLoaded(id: string): boolean | null {
  const state = useTaxonomyStore.getState();
  const holder = nodePovFromIdIn(documentTopic(), id); // t/3508
  if (holder !== null && campKeysOf(state).includes(holder)) return campFile(state, holder) !== null;
  if (id.startsWith('sit-') || id.startsWith('cc-')) return state.situations !== null;
  if (id.startsWith('pol-')) return state.policyRegistry !== null;
  return null;
}

/** Keeps the refs that resolve. A ref that does not resolve is dropped only when its part of the taxonomy has
 *  loaded (t/4675); otherwise it is kept, so it can resolve on the next load (t/490). */
function resolvableRefs(refs: TaxonomyRef[]): TaxonomyRef[] {
  const getLabelForId = useTaxonomyStore.getState().getLabelForId;
  return refs.filter(ref => {
    if (getLabelForId(ref.node_id) !== '') return true;
    const loaded = holderLoaded(ref.node_id);
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'chat-store',
      level: 'warn',
      message: loaded === false
        ? `Chat response cited an id whose taxonomy part has not loaded yet; kept: '${ref.node_id}'`
        : `Chat response cited an unresolvable taxonomy id, dropped: '${ref.node_id}'`,
    });
    return loaded === false;
  });
}

/** Parse the POVer's JSON response into content + taxonomy refs (t/490). Never shows raw JSON as the answer. */
export function parseChatResponse(text: string, model?: string): { response: string; taxonomyRefs: TaxonomyRef[] } {
  const stripped = stripThinkingBlocks(text);
  // Observability (t/2454): a stripped-vs-input difference means a reasoning model
  // (DeepSeek/Groq) emitted a <think> block. Record it so thinking-model incidents are
  // diagnosable from a flight-recorder dump without a live repro. Silent otherwise.
  if (stripped !== text.trim()) {
    getGlobalRecorder()?.record({
      type: 'chat.thinking-stripped',
      component: 'chat-store',
      level: 'debug',
      message: 'Stripped thinking block from model response',
      data: { model: model ?? null, blockLength: text.length - stripped.length },
    });
  }
  const reply = readReply(stripped);
  if (reply.path !== 'direct') {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'warn', message: `Chat reply read via ${reply.path}`, data: { model: model ?? null } });
  }
  if (reply.object) {
    const response = typeof reply.object.response === 'string' && reply.object.response ? reply.object.response : stripped;
    // t/4675: the model sometimes returns a label-slugged id (e.g. "sit-153-ensuring-ai-
    // alignment-and-control" instead of "sit-153"). It is dropped when it can't resolve in a loaded part of the taxonomy.
    const raw = Array.isArray(reply.object.taxonomy_refs) ? reply.object.taxonomy_refs : [];
    const refs: TaxonomyRef[] = raw
      .filter((r: Record<string, unknown>) => r.node_id && typeof r.node_id === 'string')
      .map((r: Record<string, unknown>) => ({ node_id: r.node_id as string, relevance: (r.relevance as string) || '' }));
    return { response, taxonomyRefs: resolvableRefs(refs) };
  }
  if (reply.salvaged !== undefined) return { response: reply.salvaged, taxonomyRefs: [] };
  // A reply that starts as a JSON object but could not be read: never show the raw JSON.
  if (stripped.startsWith('{')) return { response: 'The reply was cut off before the answer was complete.', taxonomyRefs: [] };
  return { response: stripped, taxonomyRefs: [] };
}

/** Build transcript text for context window */
function formatTranscriptForContext(transcript: ChatEntry[], poverLabel: string): string {
  if (transcript.length === 0) return '';
  const lines: string[] = [];
  for (const entry of transcript) {
    if (isModeChangeMarker(entry)) continue;
    const speaker = entry.speaker === 'user' ? 'You' : entry.speaker === 'system' ? 'System' : poverLabel;
    lines.push(`${speaker}: ${entry.content}`);
  }
  return lines.join('\n\n');
}

function createChatGuard(get: () => { activeChatId: string | null }): () => boolean {
  const capturedId = get().activeChatId;
  return () => {
    if (capturedId !== get().activeChatId) {
      console.warn(`[chat] Active chat changed during async operation`);
      return false;
    }
    return true;
  };
}

// ── Store interface ──────────────────────────────────────

/** t/1490 (t/1487 C): Home asks the chat tab to open New Chat with a camp preselected; ChatTab consumes and clears it. */
export interface PendingNewChat { camp: 'accelerationist' | 'safetyist' | 'skeptic'; mode?: ChatMode; topic?: string }

interface ChatStore {
  pendingNewChat: PendingNewChat | null;
  requestNewChat: (req: PendingNewChat) => void;
  clearPendingNewChat: () => void;
  sessions: ChatSessionSummary[];
  sessionsLoading: boolean;

  activeChatId: string | null;
  activeChat: ChatSession | null;
  chatLoading: boolean;
  chatGenerating: boolean;
  chatError: string | null;
  chatStreamingText: string | null;
  /** t/2484: every raw chunk of the reply in flight (the JSON envelope included); `chatStreamingText` is the prose derived from it. */
  chatStreamingRaw: string;
  chatActivity: string | null;
  chatModel: string | null;

  /** t/4888: ChatTab's Community selection, lifted from local state into the store so
   *  placeOf.ts (store-only visibility) can give an open community chat an up-crumb. */
  activeCommunityChat: CommunityChat | null;
  setActiveCommunityChat: (chat: CommunityChat | null) => void;

  // Actions
  loadSessions: () => Promise<void>;
  /** `tag`: the chat's POV tag (t/3995); omit for an untagged chat. `temperature`: t/4774, chosen
   *  from the shared ModelPicker's slider at creation; omit to use the mode's default. */
  createChat: (mode: ChatMode, pover: Exclude<SpeakerId, 'user'>, topic: string, chatModel?: string, tag?: SeatTag, temperature?: number) => Promise<string>;
  loadChat: (id: string) => Promise<void>;
  deleteChat: (id: string) => Promise<void>;
  renameChat: (id: string, newTitle: string) => Promise<void>;
  /** t/2491: update one chat by id without touching `updated_at`; `apply` returns the new chat or null to store nothing. */
  applyChatUpdate: (id: string, apply: (current: ChatSession) => ChatSession | null) => Promise<void>;
  changeMode: (mode: ChatMode) => Promise<void>;
  saveChat: () => Promise<void>;
  appendStreamingText: (chunk: string) => void;
  sendMessage: (message: string) => Promise<void>;
  generateOpening: () => Promise<void>;
}

export const useChatStore = create<ChatStore>((set, get) => ({
  pendingNewChat: null,
  requestNewChat: (req) => set({ pendingNewChat: req }),
  clearPendingNewChat: () => set({ pendingNewChat: null }),
  sessions: [],
  sessionsLoading: false,
  activeChatId: null,
  activeChat: null,
  chatLoading: false,
  chatGenerating: false,
  chatError: null,
  chatStreamingText: null,
  chatStreamingRaw: '',
  chatActivity: null,
  activeCommunityChat: null,
  setActiveCommunityChat: (chat) => set({ activeCommunityChat: chat }),
  chatModel: null,

  loadSessions: async () => {
    set({ sessionsLoading: true });
    try {
      const raw = await api.listChatSessions();
      set({ sessions: raw as ChatSessionSummary[] });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'error', message: 'Failed to load chat sessions', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    } finally {
      set({ sessionsLoading: false });
    }
  },

  createChat: async (mode, pover, topic, chatModel, tag, temperature) => {
    const id = generateId();
    const now = nowISO();
    const session: ChatSession = {
      id,
      title: topic, // t/2491: the FULL topic (no hard cut); the AI short title lands in `short_title` below, and readers show short_title ?? title
      created_at: now,
      updated_at: now,
      mode,
      topic,
      pover,
      transcript: [],
      chat_model: chatModel,
      // Absent (not undefined-valued) when untagged/unset, so old-shaped sessions serialize as before.
      ...(tag ? { pov_tag: tag.pov_tag, tag_mode: tag.tag_mode } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
    };
    await api.saveChatSession(session);
    api.trackEvent('chat_start', 'chat', { mode, pover });
    const sessions = await api.listChatSessions();
    set({ sessions: sessions as ChatSessionSummary[] });
    // t/2491: drafted after creation, never awaited: a failure (WARN) leaves short_title unset and never fails or delays the chat.
    void runChatTitleDraft(session, chatModel || getStoredModel(), (chatId, apply) => get().applyChatUpdate(chatId, apply));
    return id;
  },

  // t/2491: read-modify-write of one chat by id; `apply` returns the changed chat, or null for "nothing to store". The active chat is the freshest copy (a
  // message may have been added meanwhile), so it is the one updated and saved; another chat is loaded, updated and saved. `updated_at` is left alone: a title
  // is not activity, so the list order does not move.
  applyChatUpdate: async (id, apply) => {
    const { activeChat } = get();
    const current = activeChat && activeChat.id === id ? activeChat : (await api.loadChatSession(id)) as ChatSession;
    const next = apply(current);
    if (!next) return;
    if (activeChat && activeChat.id === id) set({ activeChat: next });
    await api.saveChatSession(next);
    const sessions = await api.listChatSessions();
    set({ sessions: sessions as ChatSessionSummary[] });
  },

  loadChat: async (id) => {
    set({ chatLoading: true, chatError: null, chatGenerating: false });
    try {
      const raw = await api.loadChatSession(id);
      const session = raw as ChatSession;
      
      // t/282: Normalize old chats — backfill missing ref labels from taxonomy
      const context = buildNormalizerContext();
      normalizeSession(session, context);
      
      set({
        activeChatId: session.id,
        activeChat: session,
        chatModel: session.chat_model || null,
      });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'error', message: 'Failed to load chat session', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ chatError: `Failed to load chat: ${err}` });
    } finally {
      set({ chatLoading: false });
    }
  },

  // t/93: a failed delete rejects (after recording and setting chatError), so ChatTab's bulk
  // dialog can count it and keep the row selected; it used to resolve and read as a success. The
  // single-row handleDelete relies on chatError for its message (t/89), so it stays. A refresh
  // failure after a successful delete only WARNs: the chat is gone, so it must not read as failed.
  deleteChat: async (id) => {
    try {
      await api.deleteChatSession(id);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'error', message: 'Failed to delete chat session', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ chatError: `Failed to delete chat: ${err}` });
      throw err;
    }
    const { activeChatId } = get();
    if (activeChatId === id) {
      set({ activeChatId: null, activeChat: null, chatModel: null });
    }
    try {
      const sessions = await api.listChatSessions();
      set({ sessions: sessions as ChatSessionSummary[] });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'warn', message: `Chat ${id} deleted, but refreshing the session list failed (WARN: the list may be stale until the next refresh)`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    }
  },

  renameChat: async (id, newTitle) => {
    const { activeChat, sessions } = get();
    if (activeChat && activeChat.id === id) {
      const updated = renamed(activeChat, newTitle);
      set({ activeChat: updated });
      await api.saveChatSession(updated);
    } else {
      // Load, rename, save
      try {
        const raw = await api.loadChatSession(id);
        await api.saveChatSession(renamed(raw as ChatSession, newTitle));
      } catch (err) {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'error', message: 'Failed to rename chat session', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      }
    }
    // Update session list
    set({
      sessions: sessions.map(s => s.id === id ? { ...s, title: newTitle, short_title: newTitle, title_provenance: 'human-edited' as const, updated_at: nowISO() } : s),
    });
  },

  changeMode: async (mode) => {
    const { activeChat } = get();
    if (!activeChat) return;
    // t/2450: a mode change mid-chat leaves a marker in the transcript (saved with the chat, so it shows on reopening and in exports). Only when the mode really changes and
    // there is a transcript: an empty chat has no turn the change could fall between, and generateOpening's `transcript.length > 0` check must not be tripped.
    const marker: ChatEntry[] = mode !== activeChat.mode && activeChat.transcript.length > 0
      ? [{ id: generateId(), timestamp: nowISO(), speaker: 'system', content: `Mode changed to ${CHAT_MODE_INFO[mode].label}`, taxonomy_refs: [], metadata: { kind: MODE_CHANGE_KIND, from: activeChat.mode, to: mode } }]
      : [];
    const updated = { ...activeChat, mode, transcript: [...activeChat.transcript, ...marker], updated_at: nowISO() };
    set({ activeChat: updated });
    await api.saveChatSession(updated);
    // Update session list
    const sessions = await api.listChatSessions();
    set({ sessions: sessions as ChatSessionSummary[] });
  },

  saveChat: async () => {
    const { activeChat } = get();
    if (!activeChat) return;
    const updated = { ...activeChat, updated_at: nowISO() };
    set({ activeChat: updated });
    await api.saveChatSession(updated);
  },

  appendStreamingText: (chunk) => {
    // t/2484: keep every raw chunk (the final parse reads the whole reply) and show only the prose derived from it
    set((state) => { const raw = state.chatStreamingRaw + chunk; return { chatStreamingRaw: raw, chatStreamingText: streamingProse(raw) || null }; }); // null (no words yet) keeps the typing indicator showing
  },

  generateOpening: async () => {
    const { activeChat, saveChat, chatGenerating } = get();
    if (!activeChat || activeChat.transcript.length > 0 || chatGenerating) return;

    const isStillValid = createChatGuard(get);
    set({ chatGenerating: true, chatError: null, chatStreamingText: null, chatStreamingRaw: '' });

    const finishRun = registerRun('chat', activeChat.id, activeChat.topic);
    // Default 'aborted': every isStillValid() early-return below exits through finally before
    // either terminal assignment runs, and 'aborted' — not a success, not a thrown failure — is
    // the accurate outcome for a run that was invalidated out from under it.
    let outcome: RunOutcome = 'aborted';

    try {
      if (!taxonomyPartsLoaded()) await waitForTaxonomy();
      const info = chatSoul(activeChat);
      const turn = await chatTaxonomyTurnFor(info.pov, activeChat, '');
      if (!isStillValid()) return;
      const model = getConfiguredModel();
      const temperature = resolveChatTemperature(activeChat);

      const systemInstruction = chatSystemPrompt(
        info.label, info.pov, info.personality,
        activeChat.mode, activeChat.topic, turn.block,
      );
      const userContent = chatOpeningPrompt(activeChat.mode, activeChat.topic);

      const { text: fullText, rawFields } = await streamChatWithProgress(
        systemInstruction,
        [{ role: 'user', content: userContent }],
        model,
        temperature,
        `${info.label} is thinking...`,
        set,
        (chunk) => get().appendStreamingText(chunk),
        undefined,
        activeChat.id,
      );

      if (!isStillValid()) return;

      const { response, taxonomyRefs } = parseChatResponse(fullText, model);

      // t/169: the opening answer carries raw_prompt/raw_response for the How panel, like sendMessage's (t/4848).
      const entry: ChatEntry = {
        id: generateId(),
        timestamp: nowISO(),
        speaker: activeChat.pover,
        content: response,
        taxonomy_refs: taxonomyRefs,
        ...rawFields,
        ...turn.trace,
      };

      const updated = {
        ...get().activeChat!,
        transcript: [...get().activeChat!.transcript, entry],
        updated_at: nowISO(),
      };
      set({ activeChat: updated });
      await api.saveChatSession(updated);

      // Update session list
      const sessions = await api.listChatSessions();
      set({ sessions: sessions as ChatSessionSummary[] });
      outcome = 'done';
    } catch (err) {
      outcome = 'error';
      getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'error', message: 'Failed to generate opening message', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ chatError: chatErrorText(err, 'Failed to start conversation'), chatStreamingText: null, chatStreamingRaw: '' });
      // createChat pre-saved an empty session before generation; the opening never landed, so remove
      // it from storage + the sidebar list rather than leaving a stale empty chat (t/2491). Cleanup
      // failures must not mask the original error, so they're swallowed after being recorded.
      try {
        await api.deleteChatSession(activeChat.id);
        const sessions = await api.listChatSessions();
        set({ sessions: sessions as ChatSessionSummary[] });
      } catch (cleanupErr) {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'warn', message: 'Failed to clean up empty chat session after opening failure', error: { name: (cleanupErr as Error).name ?? 'Error', message: String(cleanupErr), stack: (cleanupErr as Error).stack } });
      }
    } finally {
      finishRun(outcome);
      set({ chatGenerating: false });
    }
  },

  sendMessage: async (message) => {
    const { activeChat, chatGenerating } = get();
    if (!activeChat || !message.trim() || chatGenerating) return;

    const isStillValid = createChatGuard(get);
    set({ chatGenerating: true, chatError: null, chatStreamingText: null, chatStreamingRaw: '' });

    const finishRun = registerRun('chat', activeChat.id, activeChat.topic);
    // Default 'aborted' — see generateOpening's identical isStillValid()-early-return rationale.
    let outcome: RunOutcome = 'aborted';

    // Add user message to transcript
    const userEntry: ChatEntry = {
      id: generateId(),
      timestamp: nowISO(),
      speaker: 'user',
      content: message.trim(),
      taxonomy_refs: [],
    };

    const withUserMsg = {
      ...activeChat,
      transcript: [...activeChat.transcript, userEntry],
      updated_at: nowISO(),
    };
    set({ activeChat: withUserMsg });

    getGlobalRecorder()?.record({
      type: 'chat.user-message',
      component: 'chat-store',
      level: 'info',
      message: 'User sent chat message',
      data: {
        message_text: message.trim().slice(0, 500),
        chat_session_id: activeChat.id,
        pover: activeChat.pover,
        transcript_length: withUserMsg.transcript.length,
      },
    });

    try {
      if (!taxonomyPartsLoaded()) await waitForTaxonomy();
      const info = chatSoul(activeChat);
      const turn = await chatTaxonomyTurnFor(info.pov, activeChat, message.trim());
      const model = getConfiguredModel();
      const temperature = resolveChatTemperature(activeChat);

      const detectedUrls = extractHttpUrls(message.trim());
      const urlDetected = detectedUrls.length > 0;
      const urlContext = urlDetected;
      getGlobalRecorder()?.record({
        type: 'chat.url-context-decision',
        component: 'chat-store',
        level: 'info',
        message: 'URL context gating decision',
        data: {
          url_detected: urlDetected,
          url_context_enabled: urlContext,
          gating_reason: !urlDetected ? 'no-url' : 'enabled',
          ingestion_path: urlContext ? 'provider' : 'none',
          model,
        },
      });
      const systemInstruction = chatSystemPrompt(
        info.label, info.pov, info.personality,
        activeChat.mode, activeChat.topic, turn.block,
        urlContext,
      );
      const transcriptText = formatTranscriptForContext(
        withUserMsg.transcript, info.label,
      );
      // PQ-7: Extract prior claims from POVer's responses for consistency tracking
      const priorClaims = withUserMsg.transcript
        .filter(e => e.speaker !== 'user' && !isModeChangeMarker(e) && e.content.length > 20)
        .map(e => {
          // Take the first substantive sentence as a claim summary
          const firstSentence = e.content.match(/^[^.!?]+[.!?]/)?.[0] ?? e.content.slice(0, 120);
          return firstSentence.trim();
        })
        .filter(Boolean);
      const userContent = chatContinuationPrompt(message.trim(), transcriptText, priorClaims);

      const activity = chatActivityLabel(urlContext, info.label);
      const { text: fullText, urlContextMetadata, rawFields } = await streamChatWithProgress(
        systemInstruction,
        [{ role: 'user', content: userContent }],
        model,
        temperature,
        activity,
        set,
        (chunk) => get().appendStreamingText(chunk),
        urlContext,
        activeChat.id,
      );

      if (!isStillValid()) return;

      const { response, taxonomyRefs } = parseChatResponse(fullText, model);

      // t/4848: include raw_prompt and raw_response for the How panel
      const poverEntry: ChatEntry = {
        id: generateId(),
        timestamp: nowISO(),
        speaker: activeChat.pover,
        content: response,
        taxonomy_refs: taxonomyRefs,
        ...(urlContextMetadata && { url_context_metadata: urlContextMetadata }),
        ...rawFields,
        ...turn.trace,
      };

      const updated = {
        ...get().activeChat!,
        transcript: [...get().activeChat!.transcript, poverEntry],
        updated_at: nowISO(),
      };
      set({ activeChat: updated });
      await api.saveChatSession(updated);

      // Update session list
      const sessions = await api.listChatSessions();
      set({ sessions: sessions as ChatSessionSummary[] });
      outcome = 'done';
    } catch (err) {
      if (!isStillValid()) return;
      outcome = 'error';
      getGlobalRecorder()?.record({ type: 'system.error', component: 'chat-store', level: 'error', message: 'Failed to send chat message', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ chatError: chatErrorText(err, 'Response failed'), chatStreamingText: null, chatStreamingRaw: '' });
    } finally {
      finishRun(outcome);
      set({ chatGenerating: false });
    }
  },
}));
