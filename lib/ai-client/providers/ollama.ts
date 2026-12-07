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

export { OLLAMA_DEFAULT_BASE_URL, normalizeOllamaBaseUrl };
/** Alias of OLLAMA_DEFAULT_BASE_URL, kept for existing importers. */
export const OLLAMA_BASE = OLLAMA_DEFAULT_BASE_URL;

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

export async function generateViaOllama(
  fetchFn: FetchFn,
  prompt: string,
  apiModelId: string,
  _apiKey: string, // unused — Ollama is local, no auth needed
  opts: GenerateOptions,
): Promise<ProviderResult> {
  const timeoutMs = opts.timeoutMs!;

  const messages: { role: string; content: string }[] = [];
  if (opts.systemMessage) messages.push({ role: 'system', content: opts.systemMessage });
  messages.push({ role: 'user', content: prompt });

  const reqBody: Record<string, unknown> = {
    model: apiModelId,
    messages,
    temperature: opts.temperature ?? DEFAULT_TEMPERATURE,
    max_tokens: opts.maxTokens ?? 8192,
  };

  // Structured JSON output via Ollama's format parameter
  if (opts.responseSchema) {
    reqBody.format = opts.responseSchema;
  } else if (opts.jsonMode) {
    reqBody.format = 'json';
  }

  const { response, bodyText, diagnostics } = await fetchWithDiagnostics(fetchFn, `${ollamaBaseFor(opts)}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reqBody),
    signal: makeFetchSignal(timeoutMs, opts.signal),
  }, 120_000, 'Reading Ollama response');

  if (response.status === 503 || response.status === 500) {
    throw new ActionableError({
      goal: 'Generate text via Ollama',
      problem: `Ollama ${response.status}: ${bodyText.slice(0, 200)}`,
      location: 'ai-client.generateViaOllama',
      nextSteps: [
        'Verify Ollama is running: ollama serve',
        'Check if the model is pulled: ollama list',
        'Pull the model: ollama pull gemma4:4b-it-q4_0',
      ],
    });
  }
  if (!response.ok) {
    throw new ActionableError({
      goal: 'Generate text via Ollama',
      problem: `Ollama API error ${response.status}: ${bodyText.slice(0, 500)}`,
      location: 'ai-client.generateViaOllama',
      nextSteps: [
        'Check if Ollama is running: ollama serve',
        'Verify the model name: ollama list',
        'Try a different model',
      ],
    });
  }

  let json: {
    model?: string; // provider-reported served identity (t/3677)
    choices?: { message: { content: string }; finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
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
  const text = json.choices[0].message.content;
  const u = json.usage;
  const usage = u ? {
    promptTokens: u.prompt_tokens,
    completionTokens: u.completion_tokens,
    totalTokens: u.total_tokens,
  } : undefined;
  const rawStopReason = json.choices[0].finish_reason ?? undefined;
  return { text, usage, rawResponsePreview: text ? undefined : bodyText.slice(0, 200), stopReason: normalizeStopReason(rawStopReason), rawStopReason, diagnostics, providerReportedModel: json.model };
}
