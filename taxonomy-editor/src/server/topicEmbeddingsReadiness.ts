// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2163 D2c part 2 (Platform Architect p/475#23, t/2163#8): the `/readyz` embeddings canary of an EXPLICIT topic list, read from the default topic's OWN
 * embeddings file and not from a constant. The platform's embeddings file sits at a fixed name in the pack's taxonomy directory.
 *
 *  - The canary id is the first node id in the file: no constant in server code, no manifest field.
 *  - ABSENT file: the topic is READY without it (a new pack has none until the embedder has run). One WARN at boot names the topic.
 *  - PRESENT but unreadable, not JSON, not an embeddings envelope, empty, or whose canary does not resolve to a real 384-dim non-zero vector: NOT ready.
 *    Absent and broken never share an answer.
 *  - `/readyz` stays ONE answer, decided by the default topic; another topic's embeddings never change it.
 *  - A derived one-topic list never runs this probe: `/readyz` keeps `getEmbeddingsResolution()` byte for byte.
 *
 * The file read and the context are arguments, so this file imports no storage module.
 */

export const EMBEDDING_DIMENSION = 384; // all-MiniLM-L6-v2, what the loader documents

export type EmbeddingsProbe =
  | { kind: 'absent' }
  | { kind: 'ready'; canaryId: string; nodeCount: number }
  | { kind: 'broken'; reason: 'unreadable' | 'invalid-json' | 'not-an-envelope' | 'empty' | 'canary-not-resolving' };

/** Reads one file: its text, null when it does not exist; throws when the store cannot be reached. */
export type ReadText = (fullPath: string) => Promise<string | null>;

/** Probe one embeddings file. Never throws. */
export async function probeEmbeddingsFile(fullPath: string, read: ReadText): Promise<EmbeddingsProbe> {
  let text: string | null;
  try { text = await read(fullPath); } catch { /* telemetry — silent by design: the outcome is the 'unreadable' state, shown on /readyz and logged once by the caller */ return { kind: 'broken', reason: 'unreadable' }; }
  if (text === null) return { kind: 'absent' };
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { /* telemetry — silent by design: the outcome is the 'invalid-json' state */ return { kind: 'broken', reason: 'invalid-json' }; }
  const nodes = (parsed as { nodes?: unknown } | null)?.nodes;
  if (typeof nodes !== 'object' || nodes === null || Array.isArray(nodes)) return { kind: 'broken', reason: 'not-an-envelope' };
  const ids = Object.keys(nodes);
  if (ids.length === 0) return { kind: 'broken', reason: 'empty' };
  const canaryId = ids[0];
  const vec = (nodes as Record<string, { vector?: unknown } | null>)[canaryId]?.vector;
  const resolves = Array.isArray(vec) && vec.length === EMBEDDING_DIMENSION && vec.every((v) => typeof v === 'number' && Number.isFinite(v)) && vec.some((v) => v !== 0);
  return resolves ? { kind: 'ready', canaryId, nodeCount: ids.length } : { kind: 'broken', reason: 'canary-not-resolving' };
}

/** What `/readyz` reads: the boot probe of an explicit list's default topic, or `unset` (a derived list, or the probe has not finished). */
export type BootEmbeddingsState = { kind: 'unset' } | EmbeddingsProbe;

export interface BootEmbeddingsReadiness {
  get(): BootEmbeddingsState;
  set(next: BootEmbeddingsState): void;
}

/** The holder: an object, no module-level state (ADR-0004 rule 6). */
export function createBootEmbeddingsReadiness(): BootEmbeddingsReadiness {
  let state: BootEmbeddingsState = { kind: 'unset' };
  return { get: () => state, set: (next) => { state = next; } };
}

export interface BootEmbeddingsDeps {
  registry: { readonly derived: boolean; readonly defaultId: string };
  holder: BootEmbeddingsReadiness;
  /** The default topic's context: where its embeddings file is (`resolve(`${taxonomyDir}/embeddings.json`)`). */
  embeddingsPath: () => Promise<string>;
  read: ReadText;
  warn: (message: string) => void;
}

/** Run once at boot, after the data root is ready. A derived list: nothing runs and the holder stays `unset`. Never throws. */
export async function runBootEmbeddingsProbe(deps: BootEmbeddingsDeps): Promise<void> {
  if (deps.registry.derived) return;
  let probe: EmbeddingsProbe;
  try { probe = await probeEmbeddingsFile(await deps.embeddingsPath(), deps.read); } catch { /* telemetry — silent by design: a path that cannot be built is the 'unreadable' state below */ probe = { kind: 'broken', reason: 'unreadable' }; }
  deps.holder.set(probe);
  if (probe.kind === 'absent') deps.warn(`Topic '${deps.registry.defaultId}' has no embeddings file: it is ready without one, and similarity features are off for it until the embedder has run`);
  if (probe.kind === 'broken') deps.warn(`Topic '${deps.registry.defaultId}' embeddings file is present but not usable (${probe.reason}): /readyz reports not ready`);
}

/** What `/readyz` answers from the boot probe, or null to fall through to today's check (a derived list, or the probe has not finished). */
export function readyzAnswerFromBootEmbeddings(holder: BootEmbeddingsReadiness | undefined): { statusCode: number; body: Record<string, unknown> } | null {
  const state: BootEmbeddingsState = holder?.get() ?? { kind: 'unset' };
  switch (state.kind) {
    case 'unset': return null;
    case 'absent': return { statusCode: 200, body: { status: 'ready', nodeCount: null, resolves: false, embeddings: 'absent' } };
    case 'ready': return { statusCode: 200, body: { status: 'ready', nodeCount: state.nodeCount, resolves: true } };
    case 'broken': return { statusCode: 503, body: { status: 'warming', present: true, resolves: false, reason: `embeddings-${state.reason}` } };
  }
}
