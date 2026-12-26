// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3340: what every request sent to an AI provider used, per model, so a caller can charge the real cost. A request is counted as it
 * leaves, so one that fails, hangs or is retried is still there, marked as having no usage, and one refused before sending is not.
 */

export interface ModelUsage {
  /** The registry id, as a plan names it. */
  model: string;
  apiModelId: string;
  backend: string;
  /** Every request sent, retries and fallbacks included. */
  calls: number;
  /** Requests whose usage is unknown (the failed ones among them): a caller charges its estimate for each. */
  callsWithoutUsage: number;
  failedCalls: number;
  /** All input, cached reads included. */
  inputTokens: number;
  /** All billed output, thinking included. */
  outputTokens: number;
  /** The part of `inputTokens` read from the provider's cache. */
  cachedTokens: number;
}

interface Used { usage?: { promptTokens?: number; completionTokens?: number; cachedTokens?: number }; diagnostics?: { thoughtsTokenCount?: number } }

export interface UsageLedger {
  /** Runs one provider call. `send` must make its request with the fetch it is handed: that is what counts it. */
  track<T extends object>(target: { model: string; apiModelId: string; backend: string }, baseFetch: typeof globalThis.fetch, send: (fetch: typeof globalThis.fetch) => Promise<T>): Promise<T>;
  totals(): ModelUsage[];
}

/** Ollama's `/api/ps` asks the server which models are loaded (t/3432): not an AI request, so it is not counted. */
const isStatusQuery = (input: Parameters<typeof globalThis.fetch>[0]): boolean =>
  (input instanceof Request ? input.url : String(input)).endsWith('/api/ps');

export function createUsageLedger(): UsageLedger {
  const rows = new Map<string, ModelUsage>();
  return {
    async track(target, baseFetch, send) {
      const key = `${target.backend}/${target.apiModelId}/${target.model}`;
      let row = rows.get(key);
      if (!row) {
        row = { ...target, calls: 0, callsWithoutUsage: 0, failedCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
        rows.set(key, row);
      }
      const counts = row;
      let requests = 0;
      const countedFetch: typeof globalThis.fetch = (input, init) => {
        if (isStatusQuery(input)) return baseFetch(input, init);
        requests++;
        counts.calls++;
        counts.callsWithoutUsage++;
        return baseFetch(input, init);
      };
      let result: Awaited<ReturnType<typeof send>>;
      try {
        result = await send(countedFetch);
      } catch (err) {
        counts.failedCalls += requests;
        throw err;
      }
      const usage = (result as Used).usage;
      if (requests > 0 && (usage?.promptTokens !== undefined || usage?.completionTokens !== undefined)) {
        row.callsWithoutUsage--;
        // Anthropic's input count leaves cached reads out; every other provider includes them.
        row.inputTokens += (usage.promptTokens ?? 0) + (target.backend === 'claude' ? usage.cachedTokens ?? 0 : 0);
        // Gemini bills thinking but leaves it out of its answer count; no other adapter reports it separately.
        row.outputTokens += (usage.completionTokens ?? 0) + ((result as Used).diagnostics?.thoughtsTokenCount ?? 0);
        row.cachedTokens += usage.cachedTokens ?? 0;
      }
      return result;
    },
    totals: () => [...rows.values()].filter(r => r.calls > 0).map(r => ({ ...r })),
  };
}
