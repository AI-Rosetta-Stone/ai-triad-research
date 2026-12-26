// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { ActionableError } from '../../debate/errors.js';
import { makeFetchSignal } from '../retry.js';
import { fetchWithDiagnostics } from '../instrumentation.js';
import type { FetchFn, GenerateOptions, ProviderResult } from '../types.js';
import { DEFAULT_TEMPERATURE } from '../defaults.js';
import { normalizeStopReason } from './stopReason.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { OLLAMA_DEFAULT_BASE_URL, normalizeOllamaBaseUrl } from '../ollamaUrl.js';
import { getDynamicModels, type DynamicModelEntry } from '../registry.js';
import { generateViaOllamaChat, resetOllamaChatMemo } from './ollamaChat.js';
import { capReply, PROMPT_TOO_LONG, REFUSED_THINKING, cannotThink, refuseRuntimeLimit, refuseThinkingOnly, refuseTooLong, rememberCannotThink, warnOllama } from './ollamaShared.js';

export { OLLAMA_DEFAULT_BASE_URL, normalizeOllamaBaseUrl };
/** Alias of OLLAMA_DEFAULT_BASE_URL, kept for existing importers. */
export const OLLAMA_BASE = OLLAMA_DEFAULT_BASE_URL;

const DEFAULT_MAX_TOKENS = 8192;
/** Output allowance for a model that reasons first: reasoning counts against `max_tokens`, so a caller's smaller budget
 *  is raised to this too (t/3423). Matches the brief budget registry thinking models get (t/4117). */
export const OLLAMA_THINKING_MIN_MAX_TOKENS = 32_000;

function discovered(apiModelId: string, opts: GenerateOptions): DynamicModelEntry | undefined {
  return getDynamicModels('ollama', opts.baseUrl ?? OLLAMA_DEFAULT_BASE_URL).find((m) => m.apiModelId === apiModelId);
}

function maxTokensFor(found: DynamicModelEntry | undefined, opts: GenerateOptions): number {
  if (found?.thinks_by_default) return Math.max(opts.maxTokens ?? 0, OLLAMA_THINKING_MIN_MAX_TOKENS);
  return opts.maxTokens ?? DEFAULT_MAX_TOKENS;
}

/** A cut-off answer records what it used, so a dump shows whether the allowance or the server's context ran out. */
function warnCutOff(apiModelId: string, maxTokens: number, usage: ProviderResult['usage']): void {
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'ai-client',
    level: 'warn',
    message: `generateViaOllama: ${apiModelId} hit an output limit (max_tokens ${maxTokens}, prompt ${usage?.promptTokens ?? 'unknown'}, output ${usage?.completionTokens ?? 'unknown'}). Output well under max_tokens means the server's context window is too small (OLLAMA_CONTEXT_LENGTH)`,
    data: { model: apiModelId, maxTokens, promptTokens: usage?.promptTokens, completionTokens: usage?.completionTokens },
  });
}

/** How much thinking a call asks for (t/3431#3). `low` for free text. `none` when a JSON shape is asked for: a thinking
 *  model applies the shape only on calls where it happens to reason (gemma4 E4B, Ollama 0.40.22), and `none` applied it
 *  every time. A model that can't think answers 400 to either. */
export const OLLAMA_REASONING_EFFORT = 'low';
export const OLLAMA_FORMAT_REASONING_EFFORT = 'none';

/** Servers without `/api/chat`, which get the `/v1` path. In memory, per process. */
const withoutChatApi = new Set<string>();

/** Test hook: forgets which models can't think, which windows were used and which servers lack `/api/chat`. */
export function resetOllamaThinkingMemo(): void { cannotThink.clear(); withoutChatApi.clear(); resetOllamaChatMemo(); }

/** The JSON shape the answer must take. `/v1/chat/completions` reads `response_format`; it ignores `format` (t/3431). */
function responseFormatFor(opts: GenerateOptions): Record<string, unknown> {
  if (opts.responseSchema) return { response_format: { type: 'json_schema', json_schema: { name: 'response', schema: opts.responseSchema } } };
  return opts.jsonMode ? { response_format: { type: 'json_object' } } : {};
}

type OllamaReply = Awaited<ReturnType<typeof fetchWithDiagnostics>>;

/** POST the chat request with `reasoning_effort`, once more without it if the model says it can't think. */
async function postChat(fetchFn: FetchFn, base: string, reqBody: Record<string, unknown> & { model: string }, timeoutMs: number, signal: AbortSignal | undefined): Promise<OllamaReply> {
  const capped: FetchFn = async (url, init) => capReply(await fetchFn(url, init));
  const post = (body: Record<string, unknown>): Promise<OllamaReply> => fetchWithDiagnostics(capped, `${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: makeFetchSignal(timeoutMs, signal),
  }, 120_000, 'Reading Ollama response').catch((error: unknown) => {
    refuseRuntimeLimit(error);
    throw error;
  });

  const key = `${base}|${reqBody.model}`;
  if (cannotThink.has(key)) return post(reqBody);
  const effort = 'response_format' in reqBody ? OLLAMA_FORMAT_REASONING_EFFORT : OLLAMA_REASONING_EFFORT;
  const first = await post({ ...reqBody, reasoning_effort: effort });
  if (first.response.status !== 400 || !REFUSED_THINKING.test(first.bodyText)) return first;
  rememberCannotThink(key, reqBody.model);
  return post(reqBody);
}

let fallbackWarned = false;
/** Test hook: lets the once-per-process fallback WARN fire again. */
export function resetOllamaFallbackWarning(): void { fallbackWarned = false; }

/** The server a call goes to: the caller's `baseUrl`, else the default localhost with a WARN saying the fallback was taken. The WARN fires once per process, on the first call that uses the default (t/1513 ruling). */
function ollamaBaseFor(opts: GenerateOptions): string {
  if (opts.baseUrl !== undefined) return normalizeOllamaBaseUrl(opts.baseUrl);
  if (fallbackWarned) return OLLAMA_DEFAULT_BASE_URL;
  fallbackWarned = true;
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'ai-client',
    level: 'warn',
    message: `generateViaOllama: no baseUrl given; falling back to ${OLLAMA_DEFAULT_BASE_URL} (a remote server needs GenerateOptions.baseUrl, set from the overlay entry or the ollamaBaseUrl preference)`,
    data: { fallback: OLLAMA_DEFAULT_BASE_URL },
  });
  return OLLAMA_DEFAULT_BASE_URL;
}

/**
 * Check if Ollama is running locally by hitting the /api/tags endpoint.
 * Returns true if reachable, false otherwise.
 */
export async function isOllamaAvailable(fetchFn: FetchFn, baseUrl: string = OLLAMA_DEFAULT_BASE_URL): Promise<boolean> {
  try {
    const res = await fetchFn(`${normalizeOllamaBaseUrl(baseUrl)}/api/tags`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

interface OllamaJson {
  model?: string; // provider-reported served identity (t/3677)
  choices?: { message: { content: string; reasoning?: string; reasoning_content?: string }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

/** The parsed reply. THROWS on an error status, a body that isn't JSON, or one with no choices. */
function readReply(status: number, ok: boolean, bodyText: string): OllamaJson & { choices: NonNullable<OllamaJson['choices']> } {
  if (status === 503 || status === 500) {
    throw new ActionableError({
      goal: 'Generate text via Ollama',
      problem: `Ollama ${status}: ${bodyText.slice(0, 200)}`,
      location: 'ai-client.generateViaOllama',
      nextSteps: [
        'Verify Ollama is running: ollama serve',
        'Check if the model is pulled: ollama list',
        'Pull the model: ollama pull gemma4:4b-it-q4_0',
      ],
    });
  }
  if (status === 400 && PROMPT_TOO_LONG.test(bodyText)) {
    refuseTooLong(`Server reply: ${bodyText}`, [
      'On the Ollama server, set OLLAMA_CONTEXT_LENGTH to 32768 or more, then restart Ollama',
      'Or choose another model',
    ]);
  }
  if (!ok) {
    throw new ActionableError({
      goal: 'Generate text via Ollama',
      problem: `Ollama API error ${status}: ${bodyText.slice(0, 500)}`,
      location: 'ai-client.generateViaOllama',
      nextSteps: [
        'Check if Ollama is running: ollama serve',
        'Verify the model name: ollama list',
        'Try a different model',
      ],
    });
  }

  let json: OllamaJson;
  try {
    json = JSON.parse(bodyText);
  } catch {
    throw new ActionableError({
      goal: 'Parse Ollama API response',
      problem: `Ollama returned invalid JSON (${bodyText.length} bytes). First 200 chars: ${bodyText.slice(0, 200)}`,
      location: 'ai-client.generateViaOllama',
      nextSteps: ['Retry the request', 'Check the model name'],
    });
  }
  if (!json.choices?.length) {
    throw new ActionableError({
      goal: 'Generate text via Ollama',
      problem: `No choices in Ollama response: ${bodyText.slice(0, 300)}`,
      location: 'ai-client.generateViaOllama',
      nextSteps: ['Retry the request', 'Try a different model'],
    });
  }
  return { ...json, choices: json.choices };
}

/** The `/v1` path, for a server without `/api/chat`: it takes no context window and returns the answer in one piece. */
async function generateViaOpenAiPath(
  fetchFn: FetchFn,
  base: string,
  apiModelId: string,
  messages: { role: string; content: string }[],
  maxTokens: number,
  opts: GenerateOptions,
): Promise<ProviderResult> {
  const reqBody = {
    model: apiModelId,
    messages,
    temperature: opts.temperature ?? DEFAULT_TEMPERATURE,
    max_tokens: maxTokens,
    ...responseFormatFor(opts),
  };

  const { response, bodyText, diagnostics } = await postChat(fetchFn, base, reqBody, opts.timeoutMs!, opts.signal);

  const json = readReply(response.status, response.ok, bodyText);
  const text = json.choices[0].message.content;
  const u = json.usage;
  const usage = u ? {
    promptTokens: u.prompt_tokens,
    completionTokens: u.completion_tokens,
    totalTokens: u.total_tokens,
  } : undefined;
  const rawStopReason = json.choices[0].finish_reason ?? undefined;
  if (rawStopReason === 'length') warnCutOff(apiModelId, maxTokens, usage);
  const reasoning = json.choices[0].message.reasoning ?? json.choices[0].message.reasoning_content;
  if (!text && rawStopReason === 'length' && reasoning) refuseThinkingOnly(apiModelId, maxTokens, usage?.completionTokens, reasoning);
  return { text, usage, rawResponsePreview: text ? undefined : bodyText.slice(0, 200), stopReason: normalizeStopReason(rawStopReason), rawStopReason, diagnostics, providerReportedModel: json.model };
}

export async function generateViaOllama(
  fetchFn: FetchFn,
  prompt: string,
  apiModelId: string,
  _apiKey: string, // unused — Ollama is local, no auth needed
  opts: GenerateOptions,
): Promise<ProviderResult> {
  const messages: { role: string; content: string }[] = [];
  if (opts.systemMessage) messages.push({ role: 'system', content: opts.systemMessage });
  messages.push({ role: 'user', content: prompt });

  const found = discovered(apiModelId, opts);
  const maxTokens = maxTokensFor(found, opts);
  const base = ollamaBaseFor(opts);
  if (!withoutChatApi.has(base)) {
    const result = await generateViaOllamaChat(fetchFn, {
      base,
      model: apiModelId,
      messages,
      temperature: opts.temperature ?? DEFAULT_TEMPERATURE,
      maxTokens,
      thinks: found?.thinks_by_default === true,
      ...(found?.maxContextWindow !== undefined ? { modelMaxWindow: found.maxContextWindow } : {}),
    }, opts);
    if (result) return result;
    withoutChatApi.add(base);
    warnOllama(`generateViaOllama: ${base} has no /api/chat; using /v1/chat/completions, which cannot set the context window, now and for the rest of this process`, { base });
  }
  return generateViaOpenAiPath(fetchFn, base, apiModelId, messages, maxTokens, opts);
}
