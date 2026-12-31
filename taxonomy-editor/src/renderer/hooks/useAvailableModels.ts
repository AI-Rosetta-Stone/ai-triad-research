// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (t/1511 C, HLD §2.4): the models a picker can offer for one family. Every family gets the registry list. Ollama also gets the
// models found live on the user's Ollama server (desktop only: the hosted site never sends a user-supplied URL to the server, HLD §2.6 (a)).
//
// The live list is read through api.listOllamaModels (the main process registers the same entries in its own overlay, so generation
// resolves the ids). The renderer registers them in ITS overlay too, since an overlay is per process. The result is cached for the
// session; refresh() bypasses the cache. Nothing here writes ai-models.json.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@bridge';
import { registerDynamicModels, type DynamicModelEntry } from '@lib/ai-client/registry';
import { OLLAMA_DEFAULT_BASE_URL } from '@lib/ai-client/ollamaUrl';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { MODELS_BY_BACKEND, type AIBackend } from './useTaxonomyStore/slices/settingsSlice';

export interface AvailableModel { value: string; label: string; title?: string }

/** 'idle': not an Ollama family (or the hosted build). 'loading', 'loaded', 'empty' (reachable, no models) and 'error' are the live list's. */
export type AvailableModelsStatus = 'idle' | 'loading' | 'loaded' | 'empty' | 'error';

export interface AvailableModelsResult {
  models: AvailableModel[];
  status: AvailableModelsStatus;
  /** The user-facing reason when status is 'error', with any credentials in the address removed. */
  error?: string;
  /** host:port of the Ollama server, never credentials or a path (Design t/1518 §1). */
  host: string;
  /** Re-list live, bypassing the session cache. Resolves when the list has settled. */
  refresh: () => Promise<void>;
}

interface Cached { entries: DynamicModelEntry[]; error?: string; host: string }
let cache: Cached | null = null;

/** Forget the session's live list (the server URL changed). The next Ollama selection re-lists. */
export function clearOllamaModelsCache(): void { cache = null; }

/** The live list is desktop only. */
const liveListingAvailable = (): boolean => import.meta.env.VITE_TARGET !== 'web';

/** host:port of an address, never userinfo or a path. Falls back to the text with credentials stripped. */
export function hostOf(address: string): string {
  try { return new URL(address).host; } catch { /* telemetry — silent by design: not a URL, so show the text without credentials */ return stripCredentials(address); }
}

/** Removes `user:pass@` from any address inside a message, so a pasted credential is never echoed (Design t/1518 §1). */
export function stripCredentials(text: string): string {
  return text.replace(/(\bhttps?:\/\/)[^\s/@]*@/gi, '$1');
}

const NET_CAUSES: Readonly<Record<string, string>> = {
  ERR_CONNECTION_REFUSED: 'connection refused', ERR_CONNECTION_TIMED_OUT: 'timed out', ERR_TIMED_OUT: 'timed out',
  ERR_NAME_NOT_RESOLVED: 'not found', ERR_ADDRESS_UNREACHABLE: 'unreachable', ERR_CONNECTION_RESET: 'connection reset',
  ERR_UNSAFE_PORT: 'that port is blocked', ERR_CERT_AUTHORITY_INVALID: 'certificate error', ERR_CERT_COMMON_NAME_INVALID: 'certificate error',
};

/** One plain line from the bridge's error. The bridge hands over an ActionableError's whole message ("Goal: … Error: … Location: …
 *  Resolve: …"); the user sees only its Error part, credentials stripped, and a Chromium code ("net::ERR_CONNECTION_REFUSED") as the
 *  short cause Design's spec names (Design t/1518 §1: never a stack or raw text). */
export function plainOllamaError(raw: string): string {
  const text = stripCredentials(raw);
  const firstLine = text.split(/\r?\n/)[0];
  const core = (/Error:\s*(.+?)(?=\s+Location:|\s+Resolve:|\r?\n|$)/s.exec(text)?.[1] ?? firstLine).trim();
  const unreachable = /^(Can't reach Ollama at \S+?): (.+)$/.exec(core);
  if (!unreachable) return core.replace(/\.?$/, '.');
  const code = unreachable[2].replace(/^net::/, '').replace(/\.$/, '');
  return `${unreachable[1]}: ${NET_CAUSES[code] ?? code.replace(/^ERR_/, '').toLowerCase().replace(/_/g, ' ')}.`;
}

function sizeHint(name: string): string | undefined {
  const m = /:(\d+(?:\.\d+)?b)\b/i.exec(name);
  return m ? m[1].toUpperCase() : undefined;
}

/** `llama3.1:70b · 70B` when the tag carries a parameter size. */
function liveLabel(e: DynamicModelEntry): string {
  const size = sizeHint(e.apiModelId);
  return size ? `${e.apiModelId} · ${size}` : e.apiModelId;
}

let registering: Promise<void> | null = null;

/** t/3428: the overlay is per process and empty after a restart, so a saved `ollama:` id doesn't resolve until its server is listed.
 *  Never rejects: an unreachable server is recorded by readLive, and the call that needs the model reports it. */
export function registerSavedOllamaModels(): Promise<void> {
  if (!liveListingAvailable() || (cache && !cache.error)) return Promise.resolve();
  registering ??= readSavedUrl().then(readLive).then((result) => { cache = result; }).finally(() => { registering = null; });
  return registering;
}

async function readSavedUrl(): Promise<string> {
  let host = OLLAMA_DEFAULT_BASE_URL;
  try {
    const prefs = await api.getPreferences();
    const saved = (prefs as { ollamaBaseUrl?: unknown } | null)?.ollamaBaseUrl;
    if (typeof saved === 'string' && saved) host = saved;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'useAvailableModels', level: 'warn', message: 'Could not read the saved Ollama server URL; showing the default server', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
  return host;
}

async function readLive(host: string): Promise<Cached> {
  try {
    const res = await api.listOllamaModels();
    if (res.error) return { entries: [], error: plainOllamaError(res.error), host: hostOf(host) };
    const base = res.models[0]?.baseUrl ?? host;
    registerDynamicModels('ollama', res.models.map((m) => ({ name: m.apiModelId, num_ctx: m.contextWindow, thinking: m.thinks_by_default, remote: m.remote })), { baseUrl: base }); // t/3763: a thinking model has the longer time floor
    return { entries: res.models, host: hostOf(base) };
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'useAvailableModels', level: 'warn', message: 'Listing Ollama models failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return { entries: [], error: `Can't reach Ollama at ${hostOf(host)}.`, host: hostOf(host) };
  }
}

export function useAvailableModels(family: AIBackend): AvailableModelsResult {
  const live = family === 'ollama' && liveListingAvailable();
  const [state, setState] = useState<{ status: AvailableModelsStatus; data: Cached | null }>(() => (
    live && cache ? { status: cache.error ? 'error' : cache.entries.length === 0 ? 'empty' : 'loaded', data: cache } : { status: live ? 'loading' : 'idle', data: null }
  ));
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async (): Promise<void> => {
    setState((s) => ({ status: 'loading', data: s.data }));
    const url = await readSavedUrl();
    if (alive.current) setState((s) => ({ status: 'loading', data: s.data ?? { entries: [], host: hostOf(url) } })); // the line names the server while we wait
    const result = await readLive(url);
    cache = result;
    if (alive.current) setState({ status: result.error ? 'error' : result.entries.length === 0 ? 'empty' : 'loaded', data: result });
  }, []);

  useEffect(() => {
    if (!live) { setState({ status: 'idle', data: null }); return; }
    if (cache) { setState({ status: cache.error ? 'error' : cache.entries.length === 0 ? 'empty' : 'loaded', data: cache }); return; }
    void load();
  }, [live, load]);

  const registry: AvailableModel[] = (MODELS_BY_BACKEND[family] ?? []).map((m) => ({ value: m.value, label: m.label, title: m.title }));
  const liveModels: AvailableModel[] = (state.data?.entries ?? [])
    .slice().sort((a, b) => a.apiModelId.localeCompare(b.apiModelId))
    .map((e) => ({ value: e.id, label: liveLabel(e) }));
  return {
    models: live ? [...registry, ...liveModels] : registry,
    status: state.status,
    error: state.data?.error,
    host: state.data?.host ?? hostOf(OLLAMA_DEFAULT_BASE_URL),
    refresh: load,
  };
}

/** t/1514 (Design t/1518 §2): a saved Ollama model that is not on the server. The owning dialog blocks Start and shows `line`.
 *  Only an answered list counts ('loaded', or 'empty'): while loading or when the server is unreachable nothing is claimed. */
export function useSelectedModelMissing(model: string): { missing: boolean; line: string } {
  const isOllama = model.startsWith('ollama');
  const avail = useAvailableModels(isOllama ? 'ollama' : 'gemini'); // 'idle' (no call) for any other family
  const answered = avail.status === 'loaded' || avail.status === 'empty';
  const missing = isOllama && answered && !avail.models.some((m) => m.value === model);
  return { missing, line: `That model isn't on ${avail.host}. Pick another.` };
}
