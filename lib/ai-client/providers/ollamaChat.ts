// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3432: the call to Ollama's own `/api/chat`, which takes the context window per request. The answer is streamed, so a
// slow model is stopped only when it goes silent, not after a fixed total (t/3439).

import { ActionableError } from '../../debate/errors.js';
import { utf8ByteLength } from '../instrumentation.js';
import { NEVER_RETRY } from '../retry.js';
import type { FetchFn, GenerateOptions, ProviderCallDiagnostics, ProviderResult } from '../types.js';
import { normalizeStopReason } from './stopReason.js';
import { capReply, OLLAMA_MAX_LIST_BYTES, OLLAMA_MAX_REPLY_BYTES, replyTooBig, PROMPT_TOO_LONG, REFUSED_THINKING, REFUSED_THINK_LEVEL, cannotThink, refuseThinkingOnly, refuseTooLong, refuseRuntimeLimit, rememberCannotThink, warnOllama } from './ollamaShared.js';

export { OLLAMA_MAX_REPLY_BYTES };

/** The longest the model may send nothing once it has started to answer. Reasoning text counts as sending. */
export const OLLAMA_SILENCE_MS = 180_000;
/** The context windows asked for. Few and fixed: a changed `num_ctx` can make Ollama reload the model. */
export const OLLAMA_WINDOW_STEPS = [32_768, 65_536] as const;
/** Room kept for the answer when choosing the window; a model that reasons needs more. */
const ANSWER_ROOM = 8192;
const THINKING_ANSWER_ROOM = 16_384;
/** A prompt that leaves less than this for the answer is refused before sending. */
const LEAST_ANSWER_ROOM = 1024;
/** Deliberately low, so the token estimate errs high. */
const CHARS_PER_TOKEN = 3.5;
const PS_TIMEOUT_MS = 3000;
const OUT_OF_MEMORY = /more system memory|out of memory|unable to allocate|failed to allocate|cudamalloc/i;

export interface OllamaChatRequest {
  base: string;
  model: string;
  messages: { role: string; content: string }[];
  temperature: number;
  maxTokens: number;
  thinks: boolean;
  /** The model's own maximum window, when the server reported one. */
  modelMaxWindow?: number;
}

/** The largest window used so far for a `server|model`, so it never shrinks and forces a reload. */
const usedWindow = new Map<string, number>();
/** `server|model` pairs that take `think` as true or false only. */
const noThinkLevels = new Set<string>();
export function resetOllamaChatMemo(): void { usedWindow.clear(); noThinkLevels.clear(); }

interface ChatLine {
  model?: string;
  message?: { content?: string; thinking?: string };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: unknown;
}

/** `unused`: the last line of a call made for this answer whose reply was not used; its tokens were spent all the same. */
interface Answer { text: string; thinking: string; last: ChatLine; diagnostics: ProviderCallDiagnostics; unused?: ChatLine }
/** `missing`: the server has no `/api/chat`. `refused`: it said why it would not answer, before answering anything. */
type Outcome = { kind: 'answer'; answer: Answer } | { kind: 'refused'; status: number; message: string } | { kind: 'missing' };

interface Watch { signal: AbortSignal; heard: () => void; end: () => void; failure: () => unknown }

/** Aborts the request on the caller's Stop, on no first chunk within `firstMs`, or on silence after it. */
function watch(firstMs: number, caller: AbortSignal | undefined): Watch {
  const controller = new AbortController();
  const give = (ms: number): ReturnType<typeof setTimeout> => setTimeout(
    () => controller.abort(new DOMException(`Ollama sent nothing for ${Math.round(ms / 1000)} s`, 'TimeoutError')), ms);
  let timer = give(firstMs);
  const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;
  return {
    signal,
    heard: () => { clearTimeout(timer); timer = give(OLLAMA_SILENCE_MS); },
    end: () => clearTimeout(timer),
    // Not every fetch rejects with the signal's reason, so the reason is taken from the signal.
    failure: () => signal.aborted ? signal.reason : undefined,
  };
}

/** The reply's lines, one JSON object each. Stops reading as soon as `signal` aborts, whether or not fetch does, and
 *  once the reply passes `OLLAMA_MAX_REPLY_BYTES`. */
async function* lines(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<string> {
  const reader = body.getReader();
  const aborted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  aborted.catch(() => { /* observed by the race below; a reply that ends first leaves it unread */ });
  const decoder = new TextDecoder();
  let buffer = '';
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      received += value?.byteLength ?? 0;
      if (received > OLLAMA_MAX_REPLY_BYTES) replyTooBig();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const parts = buffer.split('\n');
      buffer = done ? '' : parts.pop()!;
      for (const part of parts) if (part.trim()) yield part;
      if (done) return;
    }
  } finally {
    void reader.cancel().catch(() => { /* the request is over either way */ });
  }
}

function parseLine(line: string): ChatLine {
  try {
    return JSON.parse(line) as ChatLine;
  } catch {
    throw new ActionableError({
      goal: 'Parse Ollama API response',
      problem: `Ollama sent a line that is not JSON: ${line.slice(0, 200)}`,
      location: 'ai-client.generateViaOllama',
      nextSteps: ['Retry the request', 'Check the server URL points at Ollama'],
    });
  }
}

function errorText(bodyText: string): string {
  try {
    const error = (JSON.parse(bodyText) as { error?: unknown }).error;
    return typeof error === 'string' ? error : '';
  } catch {
    return '';
  }
}

/** A 404 is also Ollama's answer for a model it does not have; only a 404 that is not that means no `/api/chat`. */
function lacksChatApi(status: number, bodyText: string): boolean {
  return (status === 404 || status === 405) && !/^model .*not found/i.test(errorText(bodyText));
}

function cutShort(model: string): never {
  throw new ActionableError({
    goal: 'Generate text via Ollama',
    problem: `The reply from ${model} ended before the model finished`,
    location: 'ai-client.generateViaOllama',
    nextSteps: ['Retry the request', 'Check the Ollama server log for a crash or a lack of memory'],
  });
}

/** A refusal's body, under the same size cap as a reply. */
async function errorBody(response: Response, signal: AbortSignal): Promise<string> {
  if (!response.body) return '';
  const kept: string[] = [];
  for await (const line of lines(response.body, signal)) kept.push(line);
  return kept.join('\n');
}

async function send(fetchFn: FetchFn, base: string, body: Record<string, unknown> & { model: string }, opts: GenerateOptions): Promise<Outcome> {
  const requestBody = JSON.stringify(body);
  const guard = watch(opts.timeoutMs!, opts.signal);
  const t0 = performance.now();
  try {
    const response = await fetchFn(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: requestBody, signal: guard.signal });
    const headersMs = performance.now() - t0;
    if (!response.ok) {
      const bodyText = await errorBody(response, guard.signal);
      if (lacksChatApi(response.status, bodyText)) return { kind: 'missing' };
      return { kind: 'refused', status: response.status, message: errorText(bodyText) || bodyText.slice(0, 500) };
    }
    let text = '';
    let thinking = '';
    let responseBytes = 0;
    let last: ChatLine = {};
    for await (const raw of lines(response.body!, guard.signal)) {
      guard.heard();
      responseBytes += utf8ByteLength(raw) + 1;
      last = parseLine(raw);
      if (last.error !== undefined) return { kind: 'refused', status: response.status, message: String(last.error) };
      text += last.message?.content ?? '';
      thinking += last.message?.thinking ?? '';
    }
    if (!last.done) cutShort(body.model);
    const diagnostics = {
      requestBytes: utf8ByteLength(requestBody),
      httpStatus: response.status,
      headersMs: Math.round(headersMs),
      bodyReadMs: Math.round(performance.now() - t0 - headersMs),
      responseBytes,
    };
    return { kind: 'answer', answer: { text, thinking, last, diagnostics } };
  } catch (error) {
    const failure = guard.failure();
    if (failure === undefined) refuseRuntimeLimit(error);
    throw failure ?? error;
  } finally {
    guard.end();
  }
}

/** The window the server has `model` loaded with now, or 0. */
async function loadedWindow(fetchFn: FetchFn, base: string, model: string): Promise<number> {
  try {
    const res = capReply(await fetchFn(`${base}/api/ps`, { signal: AbortSignal.timeout(PS_TIMEOUT_MS) }), OLLAMA_MAX_LIST_BYTES);
    if (!res.ok) return 0;
    const loaded = (await res.json() as { models?: { name?: string; context_length?: number }[] }).models;
    return loaded?.find((m) => m.name === model)?.context_length ?? 0;
  } catch (error) {
    warnOllama(`generateViaOllama: could not read /api/ps at ${base}; choosing the window without it (${error instanceof Error ? error.message : String(error)})`, { model });
    return 0;
  }
}

const tooLongSteps = ['Choose a model with a larger context window', 'Shorten the input'];

/** The largest window that may be asked for. */
const largestWindow = (request: OllamaChatRequest): number => Math.min(OLLAMA_WINDOW_STEPS[1], request.modelMaxWindow ?? OLLAMA_WINDOW_STEPS[1]);

function chooseWindow(request: OllamaChatRequest, promptTokens: number): number {
  const cap = largestWindow(request);
  if (promptTokens + LEAST_ANSWER_ROOM > cap) refuseTooLong(`It is about ${promptTokens} tokens, and the most that can be asked for is ${cap}.`, tooLongSteps);
  const need = promptTokens + (request.thinks ? THINKING_ANSWER_ROOM : ANSWER_ROOM);
  const step = need <= OLLAMA_WINDOW_STEPS[0] ? OLLAMA_WINDOW_STEPS[0] : OLLAMA_WINDOW_STEPS[1];
  return Math.min(step, cap);
}

/** The JSON shape the answer must take: a schema, or plain JSON. */
function formatFor(opts: GenerateOptions): Record<string, unknown> {
  if (opts.responseSchema) return { format: opts.responseSchema };
  return opts.jsonMode ? { format: 'json' } : {};
}

/** Send once, and once more without a thinking setting if the server or the model refuses the one sent. */
async function sendThinking(fetchFn: FetchFn, base: string, body: Record<string, unknown> & { model: string }, opts: GenerateOptions): Promise<Outcome> {
  const key = `${base}|${body.model}`;
  // `false` with a JSON shape, as `none` is on `/v1` (t/3431#3); `low` for free text.
  const think = 'format' in body ? false : 'low';
  if (cannotThink.has(key) || (think === 'low' && noThinkLevels.has(key))) return send(fetchFn, base, body, opts);
  const first = await send(fetchFn, base, { ...body, think }, opts);
  if (first.kind !== 'refused') return first;
  if (REFUSED_THINKING.test(first.message)) rememberCannotThink(key, body.model);
  else if (think === 'low' && REFUSED_THINK_LEVEL.test(first.message)) {
    noThinkLevels.add(key);
    warnOllama(`generateViaOllama: the server at ${base} takes no thinking level; sending ${body.model} none, now and for the rest of this process`, { model: body.model });
  } else return first;
  return send(fetchFn, base, body, opts);
}

function refused(request: OllamaChatRequest, window: number, status: number, message: string): never {
  if (PROMPT_TOO_LONG.test(message)) refuseTooLong(`Server reply: ${message}`, tooLongSteps);
  if (OUT_OF_MEMORY.test(message)) {
    throw new ActionableError({
      goal: 'Generate text via Ollama',
      problem: `The Ollama server does not have the memory to load ${request.model} with a context window of ${window} tokens. Server reply: ${message.slice(0, 300)}`,
      location: 'ai-client.generateViaOllama',
      nextSteps: ['Choose a smaller model', 'Free memory on the Ollama server, or run it on a machine with more'],
      code: NEVER_RETRY,
    });
  }
  throw new ActionableError({
    goal: 'Generate text via Ollama',
    problem: `Ollama API error ${status}: ${message.slice(0, 500)}`,
    location: 'ai-client.generateViaOllama',
    nextSteps: ['Check if Ollama is running: ollama serve', 'Verify the model name: ollama list', 'Try a different model'],
  });
}

/** The tokens of every call made for one answer. */
function usageOf(calls: ChatLine[]): ProviderResult['usage'] {
  if (calls.every((c) => c.prompt_eval_count === undefined && c.eval_count === undefined)) return undefined;
  const promptTokens = calls.reduce((n, c) => n + (c.prompt_eval_count ?? 0), 0);
  const completionTokens = calls.reduce((n, c) => n + (c.eval_count ?? 0), 0);
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
}

/**
 * t/3423: a reply that is all reasoning is asked for once more with thinking off, never twice. If the second reply has no
 * answer either, the first stands, so the caller gets what it got before. Both calls are counted.
 */
async function resendIfOnlyReasoning(request: OllamaChatRequest, first: Answer, lostMs: number, resend: () => Promise<Outcome>): Promise<Answer> {
  if (first.text.trim() || !first.thinking) return first;
  const { done_reason: reason, prompt_eval_count: promptTokens, eval_count: completionTokens } = first.last;
  warnOllama(`generateViaOllama: ${request.model} replied with reasoning and no answer (${reason}), after ${Math.round(lostMs / 1000)} s and ${promptTokens ?? 'unknown'} prompt and ${completionTokens ?? 'unknown'} output tokens; asking once more with thinking off`,
    { model: request.model, rawStopReason: reason, lostMs: Math.round(lostMs), promptTokens, completionTokens });
  const second = await resend();
  if (second.kind === 'answer' && second.answer.text.trim()) return { ...second.answer, unused: first.last };
  warnOllama(`generateViaOllama: asking ${request.model} again with thinking off gave no answer either`,
    { model: request.model, refusal: second.kind === 'refused' ? second.message : undefined });
  return second.kind === 'answer' ? { ...first, unused: second.answer.last } : first;
}

function toResult(request: OllamaChatRequest, window: number, promptEstimate: number, { text, thinking, last, diagnostics, unused }: Answer): ProviderResult {
  const { prompt_eval_count: promptTokens, eval_count: completionTokens, done_reason: rawStopReason } = last;
  const usage = usageOf(unused ? [unused, last] : [last]);
  if (promptTokens !== undefined && promptTokens > promptEstimate) {
    warnOllama(`generateViaOllama: the prompt was ${promptTokens} tokens, over the estimate of ${promptEstimate} used to choose the window`, { model: request.model, promptTokens, promptEstimate });
  }
  if (rawStopReason === 'length') {
    warnOllama(`generateViaOllama: ${request.model} hit an output limit (num_predict ${request.maxTokens}, num_ctx ${window}, prompt ${promptTokens ?? 'unknown'}, output ${completionTokens ?? 'unknown'}). Output well under num_predict means the context window filled up`,
      { model: request.model, maxTokens: request.maxTokens, window, promptTokens, completionTokens });
    if (!text && thinking) refuseThinkingOnly(request.model, request.maxTokens, completionTokens, thinking);
  }
  return {
    text,
    usage,
    rawResponsePreview: text ? undefined : JSON.stringify(last).slice(0, 200),
    stopReason: normalizeStopReason(rawStopReason),
    rawStopReason,
    diagnostics,
    providerReportedModel: last.model,
  };
}

/** The window to ask for once more after a refusal, if another one might work. */
function otherWindow(request: OllamaChatRequest, window: number, promptEstimate: number, outcome: Outcome): number | undefined {
  if (outcome.kind !== 'refused') return undefined;
  const [smaller] = OLLAMA_WINDOW_STEPS;
  if (OUT_OF_MEMORY.test(outcome.message) && window > smaller && promptEstimate + LEAST_ANSWER_ROOM <= smaller) {
    warnOllama(`generateViaOllama: the server could not load ${request.model} with a window of ${window}; trying ${smaller}`, { model: request.model, window });
    return smaller;
  }
  // The estimate can be low, as it is for text with few characters a token.
  const larger = largestWindow(request);
  if (PROMPT_TOO_LONG.test(outcome.message) && window < larger) {
    warnOllama(`generateViaOllama: the prompt did not fit ${request.model} with a window of ${window}; trying ${larger}`, { model: request.model, window });
    return larger;
  }
  return undefined;
}

/** The answer from `/api/chat`, or null if the server has no such endpoint. */
export async function generateViaOllamaChat(fetchFn: FetchFn, request: OllamaChatRequest, opts: GenerateOptions): Promise<ProviderResult | null> {
  const promptEstimate = Math.ceil(request.messages.reduce((n, m) => n + m.content.length, 0) / CHARS_PER_TOKEN);
  const key = `${request.base}|${request.model}`;
  const wanted = chooseWindow(request, promptEstimate);
  let window = Math.max(wanted, usedWindow.get(key) ?? 0, await loadedWindow(fetchFn, request.base, request.model));

  const body = (numCtx: number) => ({
    model: request.model,
    messages: request.messages,
    stream: true,
    // Without these Ollama silently drops the start of a prompt, or of the context while answering.
    truncate: false,
    shift: false,
    options: { num_ctx: numCtx, num_predict: request.maxTokens, temperature: request.temperature },
    ...formatFor(opts),
  });
  const ask = (numCtx: number): Promise<Outcome> => sendThinking(fetchFn, request.base, body(numCtx), opts);

  let started = performance.now();
  let outcome = await ask(window);
  const other = otherWindow(request, window, promptEstimate, outcome);
  if (other !== undefined) {
    window = other;
    started = performance.now();
    outcome = await ask(window);
  }
  if (outcome.kind === 'missing') return null;
  if (outcome.kind === 'refused') refused(request, window, outcome.status, outcome.message);
  usedWindow.set(key, window);
  const answer = await resendIfOnlyReasoning(request, outcome.answer, performance.now() - started,
    () => send(fetchFn, request.base, { ...body(window), think: false }, opts));
  return toResult(request, window, promptEstimate, answer);
}
