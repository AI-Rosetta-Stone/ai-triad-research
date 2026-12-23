// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2163 D2c part 2 (Platform Architect p/475#23, t/2163#8): the `/readyz` embeddings canary of an EXPLICIT topic list, read from the default topic's OWN
 * embeddings file and not from a constant. The platform's embeddings file sits at a fixed name in the pack's taxonomy directory.
 *
 *  - The canary ids come from the topic's TAXONOMY (the first few node ids of its first camp file) and the lookup is in the EMBEDDINGS (Platform Architect, t/2163#13,
 *    correcting his first rule): an id taken from the embeddings file itself always resolves in that file and could not catch what today's check exists for, a corpus
 *    that loads but is the wrong or stale one. Ready when at least one canary id resolves to a real vector. No constant in server code, no manifest field.
 *  - ABSENT file: today a missing file is 503 (`cache-absent`) and a deploy rolls back, so a topic whose entry does not SAY the file is optional is NOT ready:
 *    503 `embeddings-absent` (Platform Architect p/475#33, DevOps Lead). The site's topic entry says `derived: 'required' | 'optional'` (absent = required, applied by
 *    the parser, t/2357). Only `optional` makes an absent file ready (200, `embeddings: 'absent'`, one WARN); the server hands the DEFAULT topic's value to the holder.
 *  - PRESENT but unreadable, not JSON, not an embeddings envelope, empty, or whose canary does not resolve to a real 384-dim non-zero vector: NOT ready.
 *    Absent and broken never share an answer.
 *  - `/readyz` stays ONE answer, decided by the default topic; another topic's embeddings never change it.
 *  - A derived one-topic list never runs this probe: `/readyz` keeps `getEmbeddingsResolution()` byte for byte.
 *
 * KNOWN LIMITS (Platform Architect p/475#32; they close with the per-topic loader, t/2170, which carries the canary rule and the request-time error):
 *  - The probe parses the file once more at boot, after the process-wide prewarm of the embeddings cache has settled (the AI file is about 69 MB), so the two
 *    parses never overlap.
 *  - It judges the FILE, not the cache that serves requests: the cache is still process-wide. No deployed environment runs an explicit list until t/2170 is on
 *    main (the t/2182 gate precondition), so the present-file branch is an interim.
 *
 * The file read and the context are arguments, so this file imports no storage module.
 */

import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

export const EMBEDDING_DIMENSION = 384; // all-MiniLM-L6-v2, what the loader documents

/** t/2941 (TL): how soon a failed READ is tried again while nothing is loaded. A share fallback waits longer (ai/vectorSource.ts). */
export const EMBEDDINGS_LOAD_RETRY_MS = 60_000;

export type EmbeddingsProbe =
  | { kind: 'absent' }
  | { kind: 'ready'; canaryId: string; nodeCount: number }
  | { kind: 'broken'; reason: 'unreadable' | 'invalid-json' | 'not-an-envelope' | 'empty' | 'no-canary-ids' | 'canary-not-resolving' };

/** Reads one file: its text, null when it does not exist; throws when the store cannot be reached. */
export type ReadText = (fullPath: string) => Promise<string | null>;

/** Probe one embeddings file. Never throws. */
export async function probeEmbeddingsFile(fullPath: string, read: ReadText, canaryIds: readonly string[]): Promise<EmbeddingsProbe> {
  let text: string | null;
  try { text = await read(fullPath); } catch { /* telemetry — silent by design: the outcome is the 'unreadable' state, shown on /readyz and logged once by the caller */ return { kind: 'broken', reason: 'unreadable' }; }
  if (text === null) return { kind: 'absent' };
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { /* telemetry — silent by design: the outcome is the 'invalid-json' state */ return { kind: 'broken', reason: 'invalid-json' }; }
  const nodes = (parsed as { nodes?: unknown } | null)?.nodes;
  if (typeof nodes !== 'object' || nodes === null || Array.isArray(nodes)) return { kind: 'broken', reason: 'not-an-envelope' };
  const ids = Object.keys(nodes);
  if (ids.length === 0) return { kind: 'broken', reason: 'empty' };
  if (canaryIds.length === 0) return { kind: 'broken', reason: 'no-canary-ids' };
  const table = nodes as Record<string, { vector?: unknown } | null>;
  const resolved = canaryIds.find((id) => Object.prototype.hasOwnProperty.call(table, id) && vectorResolves(table[id]?.vector));
  return resolved !== undefined ? { kind: 'ready', canaryId: resolved, nodeCount: ids.length } : { kind: 'broken', reason: 'canary-not-resolving' };
}

/** A real vector: the right length, finite numbers, not all zero. */
function vectorResolves(vec: unknown): boolean {
  return Array.isArray(vec) && vec.length === EMBEDDING_DIMENSION && vec.every((v) => typeof v === 'number' && Number.isFinite(v)) && vec.some((v) => v !== 0);
}

/** The canary ids of a topic: the first few node ids of its first camp's taxonomy file. Never throws; an unreadable or empty taxonomy gives [] (the probe then says so). */
export async function topicCanaryIds(
  resolver: { current(): Promise<{ readonly campKeys: readonly string[]; taxonomyFile(campKey: string): string }> }, read: ReadText, warn: (message: string) => void, max = 5,
): Promise<string[]> {
  try {
    const ctx = await resolver.current();
    const first = ctx.campKeys[0];
    if (first === undefined) return [];
    const text = await read(ctx.taxonomyFile(first));
    if (text === null) return [];
    const nodes = (JSON.parse(text) as { nodes?: unknown } | null)?.nodes;
    if (!Array.isArray(nodes)) return [];
    return nodes.map((n) => (n as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string').slice(0, max);
  } catch (err) { // a fallback, so it says so: the probe then reports 'no-canary-ids' and /readyz shows it
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic', level: 'warn', message: 'Embeddings canary ids could not be read from the taxonomy', error: { name: err instanceof Error ? err.name : 'Error', message: 'canary ids unreadable', stack: undefined } });
    warn(`Embeddings canary ids could not be read from the taxonomy (${err instanceof Error ? err.name : 'error'}); the topic is reported not ready`);
    return [];
  }
}

/** How long an EMPTY answer (the taxonomy not readable yet) is remembered, so a public /readyz polled in a loop does not re-read the taxonomy on every probe (Security p/93#652). */
export const CANARY_IDS_EMPTY_MEMORY_MS = 7_000;

/**
 * t/2748: the canary ids of a derived one-topic list, read from the taxonomy on the first /readyz and kept once found. Concurrent probes share ONE read (single flight); an empty answer
 * is remembered for a few seconds, then asked again.
 */
export function createCanaryIdsMemo(load: () => Promise<string[]>, now: () => number = Date.now): () => Promise<readonly string[]> {
  let kept: readonly string[] | null = null;
  let inFlight: Promise<readonly string[]> | null = null;
  let emptyAt = -Infinity;
  const run = async (): Promise<readonly string[]> => {
    try {
      const ids = await load();
      if (ids.length > 0) kept = ids; else emptyAt = now();
      return ids;
    } finally { inFlight = null; }
  };
  return async () => {
    if (kept) return kept;
    if (now() - emptyAt < CANARY_IDS_EMPTY_MEMORY_MS) return [];
    inFlight ??= run();
    return inFlight;
  };
}

/** What `/readyz` reads: the boot probe of an explicit list's default topic, or `unset` (a derived list, or the probe has not finished). */
export type BootEmbeddingsState = { kind: 'unset' } | EmbeddingsProbe;

export interface BootEmbeddingsReadiness {
  /** True only when the default topic's entry says `derived: 'optional'` (t/2357): then an ABSENT file is ready. Otherwise (`required`, the default) it is 503. */
  readonly absentIsReady: boolean;
  get(): BootEmbeddingsState;
  set(next: BootEmbeddingsState): void;
}

/** The holder: an object, no module-level state (ADR-0004 rule 6). */
export function createBootEmbeddingsReadiness(opts: { absentIsReady?: boolean } = {}): BootEmbeddingsReadiness {
  let state: BootEmbeddingsState = { kind: 'unset' };
  return { absentIsReady: opts.absentIsReady === true, get: () => state, set: (next) => { state = next; } };
}

export interface BootEmbeddingsDeps {
  registry: { readonly derived: boolean; readonly defaultId: string };
  holder: BootEmbeddingsReadiness;
  /** The default topic's context: where its embeddings file is (`resolve(`${taxonomyDir}/embeddings.json`)`). */
  embeddingsPath: () => Promise<string>;
  /** The first few node ids of the default topic's taxonomy (its first camp file): the canary ids. */
  canaryIds: () => Promise<string[]>;
  /** Resolves when the process-wide embeddings prewarm has settled, so the two parses of a large file never overlap. */
  after: Promise<unknown>;
  read: ReadText;
  warn: (message: string) => void;
  /** Runs `again` after EMBEDDINGS_LOAD_RETRY_MS; a test passes its own. */
  later?: (again: () => void) => void;
}

const retryLater = (again: () => void): void => { setTimeout(again, EMBEDDINGS_LOAD_RETRY_MS).unref(); };

/** A probe that did not get as far as judging the file. `absent` is one of these: the hosted backend's read answers null for a rate limit, a 5xx or missing credentials too (Second Opinion on #8365). */
const isFailedRead = (p: EmbeddingsProbe): boolean => p.kind === 'absent' || (p.kind === 'broken' && (p.reason === 'unreadable' || p.reason === 'no-canary-ids'));

/** Run at boot, after the data root is ready, and again after a failed read until one succeeds (t/2941: an explicit list has no other retry, so one failure would hold /readyz
 *  not ready until a restart). A derived list: nothing runs and the holder stays `unset`. Never throws; resolves after the first try. */
export async function runBootEmbeddingsProbe(deps: BootEmbeddingsDeps): Promise<void> {
  if (deps.registry.derived) return;
  await deps.after.catch(() => undefined);
  await probeAndHold(deps, undefined);
}

async function probeAndHold(deps: BootEmbeddingsDeps, lastWarned: string | undefined): Promise<void> {
  let probe: EmbeddingsProbe;
  try { probe = await probeEmbeddingsFile(await deps.embeddingsPath(), deps.read, await deps.canaryIds()); } catch { /* telemetry — silent by design: a path that cannot be built is the 'unreadable' state below */ probe = { kind: 'broken', reason: 'unreadable' }; }
  deps.holder.set(probe);
  const outcome = probe.kind === 'broken' ? probe.reason : probe.kind;
  if (isFailedRead(probe)) (deps.later ?? retryLater)(() => void probeAndHold(deps, outcome));
  if (outcome === lastWarned) return; // the same failure again: one WARN, not one per retry
  if (probe.kind === 'absent') {
    deps.warn(deps.holder.absentIsReady
      ? `Topic '${deps.registry.defaultId}' has no embeddings file: it is ready without embeddings, and similarity features are off until the embedder has run`
      : `Topic '${deps.registry.defaultId}' embeddings file is missing and the entry requires it: not ready`);
  }
  if (probe.kind === 'broken') deps.warn(`Topic '${deps.registry.defaultId}' embeddings file is present but not usable (${probe.reason}): /readyz reports not ready`);
}

/** What `/readyz` answers from the boot probe, or null to fall through to today's check (a derived list, or the probe has not finished). */
export function readyzAnswerFromBootEmbeddings(holder: BootEmbeddingsReadiness | undefined): { statusCode: number; body: Record<string, unknown> } | null {
  const state: BootEmbeddingsState = holder?.get() ?? { kind: 'unset' };
  const absentIsReady = holder?.absentIsReady ?? false;
  switch (state.kind) {
    case 'unset': return null;
    case 'absent': return absentIsReady
      ? { statusCode: 200, body: { status: 'ready', nodeCount: null, resolves: false, embeddings: 'absent' } }
      : { statusCode: 503, body: { status: 'warming', present: false, resolves: false, reason: 'embeddings-absent' } };
    case 'ready': return { statusCode: 200, body: { status: 'ready', nodeCount: state.nodeCount, resolves: true, source: 'repo' } }; // read through the backend (t/2941)
    case 'broken': return { statusCode: 503, body: { status: 'warming', present: true, resolves: false, reason: `embeddings-${state.reason}` } };
  }
}
