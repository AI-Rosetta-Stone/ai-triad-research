// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { ActionableError } from '../../debate/errors.js';
import { makeFetchSignal } from '../retry.js';
import { fetchWithDiagnostics } from '../instrumentation.js';
import type { FetchFn, GenerateOptions, ProviderResult } from '../types.js';
import { DEFAULT_TEMPERATURE } from '../defaults.js';
import { normalizeStopReason } from './stopReason.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';

// t/3875: Azure upgrades a deployment to a newer model and keeps its name, so only its answer tells us the model
// now refuses `max_tokens`/`temperature`. Docs-based and mock-tested only: we have no Azure resource.
/** Floor for the newer form: reasoning tokens count against the limit, so a small cap returns no text. */
const MIN_COMPLETION_TOKENS = 16384;
/** endpoint + deployment that refused the older form; per process. */
const newerFormDeployments = new Set<string>();

/** Test-only: clear the per-process memo. */
export function _resetAzureNewerFormMemoForTests(): void {
  newerFormDeployments.clear();
}

/** True only for a 400 body saying `max_tokens` or `temperature` is unsupported. */
function refusesOlderForm(bodyText: string): boolean {
  let error: { code?: unknown; param?: unknown; message?: unknown } | undefined;
  try {
    error = (JSON.parse(bodyText) as { error?: typeof error }).error;
  } catch { /* not JSON: the message test below reads the raw body */ }
  if (error && typeof error.code === 'string' && typeof error.param === 'string') {
    return /^unsupported_(parameter|value)$/.test(error.code) && /^(max_tokens|temperature)$/.test(error.param);
  }
  const message = typeof error?.message === 'string' ? error.message : bodyText;
  return /unsupported (parameter|value):\s*'(max_tokens|temperature)'/i.test(message)
    || /'(max_tokens|temperature)' (is not supported|does not support)/i.test(message);
}

function requestBody(prompt: string, opts: GenerateOptions, newerForm: boolean): Record<string, unknown> {
  const messages: { role: string; content: string }[] = [];
  if (opts.systemMessage) messages.push({ role: 'system', content: opts.systemMessage });
  messages.push({ role: 'user', content: prompt });
  return {
    messages,
    ...(newerForm
      ? { max_completion_tokens: Math.max(opts.maxTokens ?? 0, MIN_COMPLETION_TOKENS) }
      : { temperature: opts.temperature ?? DEFAULT_TEMPERATURE, max_tokens: opts.maxTokens ?? 8192 }),
    ...(opts.jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };
}

function warnNewerForm(deployment: string, servedModel: string | undefined): void {
  getGlobalRecorder()?.record({
    type: 'ai.fallback',
    component: 'ai-client.azure',
    level: 'warn',
    message: `Azure deployment "${deployment}" (serving ${servedModel ?? 'an unreported model'}) refused max_tokens/temperature; resent with max_completion_tokens and no temperature. Later calls to it use that form for the rest of the process.`,
  });
}

function resolveEndpoint(): string {
  const endpoint = process.env.AZURE_OPENAI_ENDPOINT;
  if (!endpoint) {
    throw new ActionableError({
      goal: 'Resolve Azure OpenAI endpoint',
      problem: 'AZURE_OPENAI_ENDPOINT environment variable is not set',
      location: 'ai-client.generateViaAzure',
      nextSteps: [
        'Set AZURE_OPENAI_ENDPOINT to your Azure OpenAI resource URL (e.g., https://my-resource.openai.azure.com)',
        'Find the endpoint in Azure Portal → your OpenAI resource → Keys and Endpoint',
      ],
    });
  }
  return endpoint.replace(/\/+$/, '');
}

/** Send in the form this deployment is known to take; on a refusal of the older form, resend once in the newer one. */
async function sendWithFallback<R extends { response: Response; bodyText: string }>(
  send: (newerForm: boolean) => Promise<R>,
  memoKey: string,
  deployment: string,
): Promise<{ reply: R; newerForm: boolean; refused: boolean }> {
  const known = newerFormDeployments.has(memoKey);
  const first = await send(known);
  if (known || first.response.status !== 400 || !refusesOlderForm(first.bodyText)) {
    return { reply: first, newerForm: known, refused: false };
  }
  newerFormDeployments.add(memoKey);
  const reply = await send(true);
  if (!reply.response.ok) warnNewerForm(deployment, undefined); // a good reply is logged later, with the model it names
  return { reply, newerForm: true, refused: true };
}

/** An empty answer cut off at the limit means reasoning used it all: say so rather than return empty text. */
function assertNotSpentOnReasoning(deployment: string, servedModel: string | undefined, text: string | null, stopReason: string | undefined): void {
  if (text || stopReason !== 'length') return;
  throw new ActionableError({
    goal: 'Generate text via Azure OpenAI',
    problem: `Azure deployment "${deployment}" (serving ${servedModel ?? 'an unreported model'}) spent its whole output budget on reasoning and returned no text`,
    location: 'ai-client.generateViaAzure',
    nextSteps: ['Raise the maximum output tokens for this call', 'Switch to a different model'],
  });
}

export async function generateViaAzure(
  fetchFn: FetchFn,
  prompt: string,
  apiModelId: string,
  apiKey: string,
  opts: GenerateOptions,
): Promise<ProviderResult> {
  const timeoutMs = opts.timeoutMs!;
  const endpoint = resolveEndpoint();
  const deploymentName = apiModelId;
  const apiVersion = '2024-10-21';

  const url = `${endpoint}/openai/deployments/${deploymentName}/chat/completions?api-version=${apiVersion}`;

  const send = (newerForm: boolean) => fetchWithDiagnostics(fetchFn, url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-key': apiKey,
    },
    body: JSON.stringify(requestBody(prompt, opts, newerForm)),
    signal: makeFetchSignal(timeoutMs, opts.signal),
  }, 60_000, 'Reading Azure OpenAI response');

  const { reply, newerForm, refused } = await sendWithFallback(send, `${endpoint}/${deploymentName}`, deploymentName);
  const { response, bodyText, diagnostics } = reply;

  if (response.status === 429 || response.status === 503) {
    throw new ActionableError({
      goal: 'Generate text via Azure OpenAI',
      problem: `Azure OpenAI ${response.status}: ${bodyText.slice(0, 200)}`,
      location: 'ai-client.generateViaAzure',
      nextSteps: ['Wait a minute and retry', 'Switch to a different AI provider (Settings → AI Model)', 'Check API quota'],
    });
  }
  if (!response.ok) {
    throw new ActionableError({
      goal: 'Generate text via Azure OpenAI',
      problem: `Azure OpenAI API error ${response.status}: ${bodyText.slice(0, 500)}`,
      location: 'ai-client.generateViaAzure',
      nextSteps: ['Check your API key and endpoint', 'Verify the deployment name', 'Try a different model'],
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
      goal: 'Parse Azure OpenAI API response',
      problem: `Azure OpenAI API returned invalid JSON (${bodyText.length} bytes). First 200 chars: ${bodyText.slice(0, 200)}`,
      location: 'ai-client.generateViaAzure',
      nextSteps: ['Retry the request', 'Check the API key and deployment name'],
    });
  }
  if (!json.choices?.length) {
    throw new ActionableError({
      goal: 'Generate text via Azure OpenAI',
      problem: `No choices in Azure OpenAI response: ${bodyText.slice(0, 300)}`,
      location: 'ai-client.generateViaAzure',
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
  if (refused) warnNewerForm(deploymentName, json.model);
  if (newerForm) assertNotSpentOnReasoning(deploymentName, json.model, text, rawStopReason);
  return { text, usage, rawResponsePreview: text ? undefined : bodyText.slice(0, 200), stopReason: normalizeStopReason(rawStopReason), rawStopReason, diagnostics, providerReportedModel: json.model };
}
