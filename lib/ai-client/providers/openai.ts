// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { ActionableError } from '../../debate/errors.js';
import { makeFetchSignal } from '../retry.js';
import { fetchWithDiagnostics } from '../instrumentation.js';
import type { FetchFn, GenerateOptions, ProviderResult } from '../types.js';
import { normalizeStopReason } from './stopReason.js';

/**
 * t/3872: the least output room a request asks for. Reasoning tokens count against `max_output_tokens`, and OpenAI
 * says a small cap can end the response as `incomplete` before any visible text (guides/reasoning). Callers' caps go
 * down to 80 tokens, sized for models that did not reason. A cap is a ceiling; the prompt governs the reply length.
 */
const MIN_OUTPUT_TOKENS = 16384;

export async function generateViaOpenAI(
  fetchFn: FetchFn,
  prompt: string,
  apiModelId: string,
  apiKey: string,
  opts: GenerateOptions,
): Promise<ProviderResult> {
  const timeoutMs = opts.timeoutMs!;

  const reqBody: Record<string, unknown> = {
    model: apiModelId,
    input: prompt,
    max_output_tokens: Math.max(opts.maxTokens ?? 0, MIN_OUTPUT_TOKENS),
  };
  if (opts.systemMessage) {
    reqBody.instructions = opts.systemMessage;
  }

  const { response, bodyText, diagnostics } = await fetchWithDiagnostics(fetchFn, 'https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(reqBody),
    signal: makeFetchSignal(timeoutMs, opts.signal),
  }, 60_000, 'Reading OpenAI response');

  if (response.status === 429 || response.status === 503) {
    throw new ActionableError({
      goal: 'Generate text via OpenAI',
      problem: `OpenAI ${response.status}: ${bodyText.slice(0, 200)}`,
      location: 'ai-client.generateViaOpenAI',
      nextSteps: ['Wait a minute and retry', 'Switch to a different AI provider (Settings → AI Model)', 'Check API quota'],
    });
  }
  if (!response.ok) {
    throw new ActionableError({
      goal: 'Generate text via OpenAI',
      problem: `OpenAI API error ${response.status}: ${bodyText.slice(0, 500)}`,
      location: 'ai-client.generateViaOpenAI',
      nextSteps: ['Check your API key', 'Verify the model ID', 'Try a different model'],
    });
  }

  let json: {
    model?: string; // provider-reported served identity (t/3677)
    output?: { type: string; content?: { type: string; text: string }[] }[];
    status?: string;
    incomplete_details?: { reason?: string };
    usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number; input_tokens_details?: { cached_tokens?: number } };
  };
  try {
    json = JSON.parse(bodyText);
  } catch {
    throw new ActionableError({
      goal: 'Parse OpenAI API response',
      problem: `OpenAI API returned invalid JSON (${bodyText.length} bytes). First 200 chars: ${bodyText.slice(0, 200)}`,
      location: 'ai-client.generateViaOpenAI',
      nextSteps: ['Retry the request', 'Check the API key and model ID'],
    });
  }
  const msgOutput = json.output?.find(o => o.type === 'message');
  const text = msgOutput?.content?.find(c => c.type === 'output_text')?.text;
  if (!text) {
    throw new ActionableError({
      goal: 'Generate text via OpenAI',
      problem: `No message output in OpenAI response: ${bodyText.slice(0, 300)}`,
      location: 'ai-client.generateViaOpenAI',
      nextSteps: ['Retry the request', 'Try a different model'],
    });
  }
  const u = json.usage;
  const usage = u ? {
    promptTokens: u.input_tokens,
    completionTokens: u.output_tokens,
    cachedTokens: u.input_tokens_details?.cached_tokens,
    totalTokens: u.total_tokens,
  } : undefined;
  // Responses API surfaces truncation as status:"incomplete" + incomplete_details.reason
  // ("max_output_tokens"); a normal finish is status:"completed" — there is no choices[].finish_reason.
  const rawStopReason = json.incomplete_details?.reason ?? json.status ?? undefined;
  return {
    text,
    usage,
    rawResponsePreview: text ? undefined : bodyText.slice(0, 200),
    stopReason: normalizeStopReason(rawStopReason),
    rawStopReason,
    diagnostics,
    providerReportedModel: json.model,
  };
}
