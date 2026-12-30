// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3760: the list of models found on an Ollama server lives in memory, so after a restart a saved `ollama:` id is
// unknown until something lists the server. Every AI call comes through here first and lists the saved server if so.
// Never another model: what cannot be found is an error that names the model and the server.

import { discoverOllamaModels } from '../../../lib/electron-shared/modelDiscovery.js';
import { getDynamicModels, dynamicModelId, type FetchFn } from '../../../lib/ai-client/index.js';
import { ActionableError, errorMessage } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { readOllamaBaseUrl } from './ollamaSettings.js';

/** `ollama:<server code>:<name>`; the name may itself hold colons. */
const DISCOVERED_ID = /^ollama:[^:\s]+:(\S+)$/;
const LOCATION = 'main/ollamaOnDemand.ts → ensureOllamaModel';

/** Listings in progress, by server URL, so calls made together share one. */
const listing = new Map<string, Promise<unknown>>();

const known = (id: string): boolean => getDynamicModels('ollama').some((m) => m.id === id);

/** The server without any user name or password in its URL. */
function address(url: string): string {
  try {
    const { protocol, host } = new URL(url);
    return `${protocol}//${host}`;
  } catch {
    /* telemetry — silent by design */ // only for the message; the listing itself reports a bad URL
    return 'the saved address';
  }
}

function list(url: string, fetchFn: FetchFn): Promise<unknown> {
  let running = listing.get(url);
  if (!running) {
    running = discoverOllamaModels(url, fetchFn).finally(() => listing.delete(url));
    listing.set(url, running);
  }
  return running;
}

function refuse(id: string, problem: string, nextSteps: string[], innerError?: unknown): ActionableError {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'ollamaOnDemand', level: 'warn', message: problem, data: { model: id },
    ...(innerError ? { error: { name: (innerError as Error).name ?? 'Error', message: errorMessage(innerError) } } : {}),
  });
  return new ActionableError({ goal: 'Call the Ollama model this work uses', problem, location: LOCATION, nextSteps, innerError });
}

/**
 * Undefined, with nothing done, unless `model` is a discovered-Ollama id that this process has not yet seen; then the
 * listing to wait for. (Not an async function, so a caller with nothing to wait for need not yield.)
 */
export function ensureOllamaModel(model: string | undefined, fetchFn: FetchFn): Promise<void> | undefined {
  const match = model === undefined ? null : DISCOVERED_ID.exec(model);
  return match && !known(match[0]) ? listAndCheck(match[0], match[1], fetchFn) : undefined;
}

async function listAndCheck(id: string, name: string, fetchFn: FetchFn): Promise<void> {
  const url = await readOllamaBaseUrl();
  const server = address(url);
  if (dynamicModelId(url, name) !== id) {
    throw refuse(id, `The model "${name}" was chosen on a different Ollama server than the one saved now (${server}). Nothing was sent.`,
      ['Set the Ollama server in Settings back to the one this was started on', 'Or start again with a model from the saved server']);
  }
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'ollamaOnDemand', level: 'warn',
    message: `"${name}" was not listed yet; listing the models at ${server} before the call`,
  });
  try {
    await list(url, fetchFn);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'ollamaOnDemand', level: 'warn', message: `Listing the models at ${server} failed`,
      error: { name: (err as Error).name ?? 'Error', message: errorMessage(err) },
    });
    throw refuse(id, `Can't reach the Ollama server at ${server}, so the model "${name}" can't be used.`,
      ['Check that the server is running and reachable', 'Check the Ollama server address in Settings'], err);
  }
  if (!known(id)) {
    throw refuse(id, `The Ollama server at ${server} no longer has the model "${name}".`,
      [`Pull "${name}" on that server again`, 'Or start again with a model it has']);
  }
}
