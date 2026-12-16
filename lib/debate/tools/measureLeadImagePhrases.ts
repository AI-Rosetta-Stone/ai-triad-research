// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2364 (D-188) measurement: runs `pickLeadImageWithPhrases` over the public community debate titles and prints COUNTS plus EVERY picked image title with its phrase query.
 * It stores nothing (the store write is dropped), writes no file, and reads the titles anonymously from the hosted site's public list (GET only).
 *
 *   GEMINI_API_KEY=<the D-163 key> npx tsx lib/debate/tools/measureLeadImagePhrases.ts [--base https://<host>] [--cap-usd 0.05] [--pace-ms 3000]
 *
 * The key is read from the environment and never printed. The spend is counted per call at its WORST case (the full prompt and all of maxTokens at the
 * registry price); the run stops before a call that would pass the cap (default $0.05). Openverse is searched at most 5 times per title.
 */

import { ActionableError } from '../errors.js';
import { callProvider } from '../../ai-client/client.js';
import { loadModelRegistry, resolveModel, resolvePricingKey, estimateCost } from '../../ai-client/registry.js';
import { pickLeadImageWithPhrases } from '../leadImagePickWithPhrases.js';
import { LEAD_IMAGE_QUERY_USAGE_ID } from '../leadImagePhrases.js';
import type { LeadImageFetch } from '../leadImagePick.js';
import { redactFieldValue } from '../../flight-recorder/redact.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODEL = 'gemini-3.5-flash-lite';
const MAX_TOKENS = 256;
const MAX_CAP_USD = 0.25;
const MAX_PACE_MS = 60_000;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const stop = (problem: string, next: string[]): never => {
  throw new ActionableError({ goal: 'Measure the lead image phrase path', problem, location: 'lib/debate/tools/measureLeadImagePhrases.ts', nextSteps: next });
};

async function publicTitles(base: string): Promise<{ id: string; title: string }[]> {
  const minted = await fetch(`${base}/api/auth/anonymous`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: '{}' });
  const cookie = (minted.headers.getSetCookie?.() ?? []).map(c => c.split(';')[0]).join('; ');
  const res = await fetch(`${base}/api/community/debates`, { headers: { Cookie: cookie } });
  if (!res.ok) stop(`the public list answered ${res.status}`, ['Check --base and try again']);
  const list = await res.json() as { id: string; title: string }[];
  return list.filter(d => typeof d.id === 'string' && typeof d.title === 'string');
}

const openverseFetch: LeadImageFetch = async (url, o) => {
  try {
    const r = await fetch(url, { redirect: o.maxRedirects > 0 ? 'follow' : 'manual', signal: AbortSignal.timeout(o.timeoutMs), headers: { 'User-Agent': 'ai-triad-lead-image-measure' } });
    if (!r.ok) return { ok: false, reason: `http-${r.status}` };
    const bytes = new Uint8Array(await r.arrayBuffer());
    return bytes.length > o.maxBytes ? { ok: false, reason: 'too-big' } : { ok: true, bytes, finalUrl: r.url };
  } catch (e) { return { ok: false, reason: String((e as Error).message).slice(0, 40) }; }
};

/** The run's limits. A NaN cap would make `spent + worst > capUsd` always false and the cap would never stop the run (Security p/435#22), so both are checked. */
function readLimits(): { capUsd: number; paceMs: number } {
  const capUsd = Number(arg('cap-usd', '0.05'));
  const paceMs = Number(arg('pace-ms', '3000'));
  if (!Number.isFinite(capUsd) || capUsd <= 0 || capUsd > MAX_CAP_USD) stop(`--cap-usd must be a number above 0 and at most ${MAX_CAP_USD}`, ['Pass a valid --cap-usd, or leave it out for 0.05']);
  if (!Number.isFinite(paceMs) || paceMs < 0 || paceMs > MAX_PACE_MS) stop(`--pace-ms must be a number from 0 to ${MAX_PACE_MS}`, ['Pass a valid --pace-ms, or leave it out for 3000']);
  return { capUsd, paceMs };
}

async function main(): Promise<void> {
  const apiKey: string = process.env.GEMINI_API_KEY ?? stop('GEMINI_API_KEY is not set in this shell (the key is never printed)', ['Set GEMINI_API_KEY to the key approved for this run, then rerun']);
  const base = arg('base', 'https://taxonomy-editor.yellowbush-aeda037d.eastus.azurecontainerapps.io').replace(/\/$/, '');
  const { capUsd, paceMs } = readLimits();
  const registry = loadModelRegistry(REPO_ROOT);
  const { apiModelId, backend } = resolveModel(registry, MODEL);
  const priceKey = resolvePricingKey(registry, MODEL);
  const pricing = priceKey ? registry.pricing?.[priceKey] : undefined;
  let spent = 0, calls = 0, searches = 0, screened = 0, irrelevant = 0;
  const outcomes: Record<string, number> = {}; const steps: Record<string, number> = {}; const phraseOutcomes: Record<string, number> = {};
  const picked: string[] = [];
  const titles = await publicTitles(base);
  for (const d of titles) {
    const r = await pickLeadImageWithPhrases(
      { fetch: openverseFetch, store: { write: async () => undefined }, warn: () => undefined, onRejected: (r) => { screened += r.screened; irrelevant += r.irrelevant; } },
      { debateId: d.id, title: d.title },
      {
        model: MODEL, pricing, maxTokens: MAX_TOKENS, warn: () => undefined,
        generate: async (prompt: string) => {
          const worst = estimateCost(registry, MODEL, { promptTokens: Math.ceil(prompt.length / 4), completionTokens: MAX_TOKENS }) ?? Number.POSITIVE_INFINITY;
          if (spent + worst > capUsd) stop(`the $${capUsd} cap would be passed by the next call (spent $${spent.toFixed(5)}); no call is made`, ['Nothing further is spent in this run']);
          spent += worst; calls++;   // worst case, counted before the call: a call that is sent and fails may still be billed
          const res = await callProvider(fetch, backend, prompt, apiModelId, apiKey, { maxTokens: MAX_TOKENS, temperature: 0.3, jsonMode: true, timeoutMs: 15_000, requestedModelId: MODEL });
          return { text: res.text, model: res.providerReportedModel ?? apiModelId };
        },
      },
    );
    searches += r.searches;
    outcomes[r.attempt.outcome] = (outcomes[r.attempt.outcome] ?? 0) + 1;
    if (r.phraseCall) phraseOutcomes[r.phraseCall.outcome] = (phraseOutcomes[r.phraseCall.outcome] ?? 0) + 1;
    if (r.lead_image) {
      steps[r.step ?? '?'] = (steps[r.step ?? '?'] ?? 0) + 1;
      picked.push(`${d.title} => [${r.step}] "${r.lead_image.title ?? ''}" via "${r.lead_image.query}" (${r.lead_image.license})`);
    }
    await new Promise(res => setTimeout(res, paceMs));
  }
  console.log(JSON.stringify({ usage: LEAD_IMAGE_QUERY_USAGE_ID, total: titles.length, picked: picked.length, outcomes, steps, phraseOutcomes, modelCalls: calls, worstCaseSpendUsd: Number(spent.toFixed(5)), capUsd, openverseSearches: searches, rejectedByContentScreen: screened, rejectedByRelevanceRule: irrelevant }));
  console.log(picked.join('\n'));   // EVERY picked image with its phrase query (t/2364 second run)
}

main().catch((err: unknown) => { console.error(redactFieldValue('apiKey', err instanceof Error ? err.message : String(err))); process.exitCode = 1; });
