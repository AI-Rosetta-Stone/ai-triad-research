// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3016: a local (Ollama) model loads with a fixed context size (4096 tokens unless raised) and may cut a longer prompt without an error,
// so the judge would answer about part of a file. Before each local call the loaded size is read from the server and a prompt that does not
// fit is refused. There is no truncation and no move to another tier.
//
// To raise the limit: set OLLAMA_CONTEXT_LENGTH (for example 32768, the most qwen2.5-coder:14b supports) in the environment of the
// Ollama server and restart Ollama. It is a server setting: the /v1 API cannot set it per call.

import { actionableError } from './util.mjs';

export const CONTEXT_REFUSED_CODE = 'COHESION_CONTEXT_REFUSED'; // this prompt does not fit: the candidate's own non-win
export const CONTEXT_UNKNOWN_CODE = 'COHESION_CONTEXT_UNKNOWN'; // server down, model not pulled: stops the sweep
const LOC = 'operations/devops/cohesion/context.mjs';

const refuse = (code, problem, nextSteps) => {
  const err = actionableError({ goal: 'Judge a candidate on the local tier without truncating it', problem, location: LOC, nextSteps });
  err.code = code;
  return err;
};

/** Only the local backend has a small fixed context the server does not enforce with an error. */
export const needsContextCheck = (resolved) => resolved.backend === 'ollama';

const baseUrl = () => {
  const host = (process.env.OLLAMA_HOST || 'http://localhost:11434').replace(/\/+$/, '');
  return /^https?:\/\//.test(host) ? host : `http://${host}`;
};

/** The context size the server loaded `apiModelId` with. Loads the model first when it is not loaded (a local, free call). */
export async function loadedContextTokens(apiModelId, { fetchFn = fetch, base = baseUrl() } = {}) {
  const read = async () => {
    const res = await fetchFn(`${base}/api/ps`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`/api/ps answered ${res.status}`);
    const loaded = (await res.json()).models?.find((m) => m.name === apiModelId || m.model === apiModelId);
    return loaded?.context_length ?? null;
  };
  let size = null;
  let why = 'the server does not report a context size for it';
  try {
    size = await read();
    if (size === null) {
      const res = await fetchFn(`${base}/api/generate`, { method: 'POST', body: JSON.stringify({ model: apiModelId }), signal: AbortSignal.timeout(600_000) });
      if (!res.ok) throw new Error(`loading it answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
      size = await read();
    }
  } catch (err) { why = err.message; }
  if (!Number.isInteger(size) || size <= 0) throw refuse(CONTEXT_UNKNOWN_CODE, `cannot read the loaded context size of ${apiModelId}: ${why}`, ['Start Ollama (ollama serve) and check the model is pulled (ollama list)']);
  return size;
}

/** Refuses when the prompt plus the reply allowance does not fit the loaded context. */
export function assertFitsContext({ apiModelId, contextTokens, inputTokens, maxOutputTokens }) {
  if (inputTokens + maxOutputTokens <= contextTokens) return;
  throw refuse(
    CONTEXT_REFUSED_CODE,
    `the prompt (about ${inputTokens} tokens) plus the reply allowance (${maxOutputTokens}) does not fit the ${contextTokens}-token context of ${apiModelId}`,
    ['Set OLLAMA_CONTEXT_LENGTH for the Ollama server and restart it (see the top of context.mjs)', 'Or judge this candidate at a paid tier by choosing that usage yourself'],
  );
}
