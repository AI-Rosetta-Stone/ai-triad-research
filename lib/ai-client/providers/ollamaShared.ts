// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What both Ollama call paths share: `/api/chat` (ollamaChat.ts) and the `/v1` path for servers without it (ollama.ts).

import { ActionableError } from '../../debate/errors.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { NEVER_RETRY } from '../retry.js';

/** `server|model` pairs that refused a thinking setting, so later calls leave it off. In memory, per process. */
export const cannotThink = new Set<string>();

export const REFUSED_THINKING = /does not support thinking/i;
/** A server from before `think` took a level answers 400 to `"low"`: Go's decode error, or its list of values. */
export const REFUSED_THINK_LEVEL = /into Go struct field \S*think of type bool|invalid think value/i;
/** `/v1` and `/api/chat` word a too-long prompt differently. */
export const PROMPT_TOO_LONG = /prompt is longer than the context length|exceeds the available context size/i;

export function warnOllama(message: string, data: Record<string, unknown>): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'ai-client', level: 'warn', message, data });
}

export function rememberCannotThink(key: string, model: string): void {
  cannotThink.add(key);
  warnOllama(`generateViaOllama: ${model} does not support thinking; sending without a thinking setting, now and for the rest of this process`, { model });
}

/** The prompt did not fit the context window (t/3432). The server is running; its window is too small for this prompt. */
export function refuseTooLong(detail: string, nextSteps: string[]): never {
  throw new ActionableError({
    goal: 'Generate text via Ollama',
    problem: `The prompt is too long for the context window this Ollama server is using. ${detail.slice(0, 300)}`,
    location: 'ai-client.generateViaOllama',
    nextSteps,
    code: NEVER_RETRY,
  });
}

/** An answer that is all reasoning: the output allowance ran out before the model started to answer. */
export function refuseThinkingOnly(apiModelId: string, maxTokens: number, completionTokens: number | undefined, reasoning: string): never {
  throw new ActionableError({
    goal: 'Generate text via Ollama',
    problem: `${apiModelId} exhausted its token budget on reasoning (finish_reason: "length", max_tokens: ${maxTokens}, completion_tokens: ${completionTokens ?? 'unknown'}), producing 0 output chars. Reasoning preview: ${reasoning.slice(0, 150)}`,
    location: 'ai-client.generateViaOllama',
    nextSteps: ['If completion_tokens is well under max_tokens, the context window filled up: use a shorter prompt or a model with a larger window', 'Use a model that reasons less, or one without thinking', 'Retry the request'],
    code: NEVER_RETRY,
  });
}

/**
 * Node's fetch gives up when a reply has not begun after 300 s, whatever timeout was asked for, and Ollama sends nothing
 * until the model has loaded and read the prompt (t/3439). As `fetch failed` that would be retried, for another 300 s
 * each time, so it becomes an error that is not. Its words are chosen to match no retry rule in `withRetry`.
 */
export function refuseRuntimeLimit(error: unknown): void {
  if ((error as { cause?: { code?: unknown } } | null)?.cause?.code !== 'UND_ERR_HEADERS_TIMEOUT') return;
  throw new ActionableError({
    goal: 'Generate text via Ollama',
    problem: 'The Ollama server had not begun to reply after 300 s, the longest this program waits for a reply to begin',
    location: 'ai-client.generateViaOllama',
    nextSteps: ['Run it from the desktop app, which waits longer', 'Load the model first (ollama run <model>), then try again', 'Choose a smaller model, or shorten the input'],
  });
}

/** The most a reply may send, framing and reasoning included (t/3445). A full 65536-token window is well under half. */
export const OLLAMA_MAX_REPLY_BYTES = 32 * 1024 * 1024;

/** The limit for a model list or details reply. Up to 50 are read at once, and a real one is well under 1 MB. */
export const OLLAMA_MAX_LIST_BYTES = 4 * 1024 * 1024;

export function replyTooBig(limit: number = OLLAMA_MAX_REPLY_BYTES): never {
  throw new ActionableError({
    goal: 'Generate text via Ollama',
    problem: `The server sent more than ${limit / 1024 / 1024} MB without finishing its reply, so reading stopped`,
    location: 'ai-client.generateViaOllama',
    nextSteps: ['Check the server URL points at Ollama', 'Restart the Ollama server, then try again'],
    code: NEVER_RETRY,
  });
}

/** `response` with its body under that limit, for a path that reads the whole body at once (t/3452). */
export function capReply(response: Response, limit: number = OLLAMA_MAX_REPLY_BYTES): Response {
  if (!response.body) return response;
  let received = 0;
  const counted = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > limit) replyTooBig(limit);
      controller.enqueue(chunk);
    },
  });
  return new Response(response.body.pipeThrough(counted), { status: response.status, headers: response.headers });
}
