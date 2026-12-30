// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3708: the work after an approval (AI details, plain text, embedding) runs here, after the card is approved. Every
// waiting idea is worked, then embedded in one call, then written and saved once. `_phrase_regen_pending` is set by the
// approval's own save and cleared only when all three are done, so work cut short is found again. The taxonomy store is
// passed in (`deps`), never imported, so the store's own slices can read `isHeldForDetails` without an import cycle.

import { create } from 'zustand';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export interface DetailsJob { nodeId: string; pov: string }

export interface DetailsNode { id: string; description: string; plain_description?: string | null; graph_attributes?: object }

/** What a worked job writes: applied only once the embedding has been tried. */
export interface DetailsResult { attributes?: object; plain?: object }

export interface DetailsDeps {
  find: (job: DetailsJob) => DetailsNode | undefined;
  /** The AI details call; resolves to the node's attributes with the reply merged in. */
  details: (job: DetailsJob, node: DetailsNode) => Promise<object>;
  plain: (description: string) => Promise<object>;
  /** Resolves to the ids left stale. */
  embed: (items: { job: DetailsJob; node: DetailsNode }[]) => Promise<readonly string[]>;
  write: (job: DetailsJob, result: DetailsResult & { done: boolean }) => void;
  /** Run the writes, then save, unless the person has unsaved work of their own (it then goes out with their save).
   *  False when the save failed. */
  commit: (writes: () => void) => Promise<boolean>;
  status: (nodeId: string, status: 'pending' | 'success' | 'error', error?: string) => void;
}

export const useDetailsQueueStore = create<{ waiting: number; failed: readonly DetailsJob[] }>(() => ({ waiting: 0, failed: [] }));

const held = new Set<string>();
const queue: DetailsJob[] = [];
/** AI replies already paid for whose job has not finished, so a retry doesn't call again. Each holds the text it was
 *  made from: once the text changes, the replies are about something else. */
const paid = new Map<string, DetailsResult & { from: string }>();
let running: Promise<void> | null = null;

/** True from the approval until its work is written: the save then leaves this idea's embedding to the queue. */
export const isHeldForDetails = (nodeId: string): boolean => held.has(nodeId);
export const holdForDetails = (nodeId: string): void => { held.add(nodeId); count(); };
export const releaseDetailsHold = (nodeId: string): void => { held.delete(nodeId); count(); };

/** How many ideas are still being worked, the running ones included. */
function count(): void {
  useDetailsQueueStore.setState({ waiting: held.size });
}

function failure(job: DetailsJob, what: string, err: unknown) {
  return {
    type: 'system.error' as const, component: 'reflection-enrichment', level: 'error' as const, message: `enrichment.failed: ${what}`, data: { node_id: job.nodeId, pov: job.pov },
    error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
  };
}

interface Worked { job: DetailsJob; node: DetailsNode; error?: string }

/** The two AI calls, skipping what an earlier try already got. */
async function work(job: DetailsJob, deps: DetailsDeps): Promise<Worked | null> {
  const node = deps.find(job);
  if (!node) return null;
  const kept = paid.get(job.nodeId);
  const got = kept?.from === node.description ? kept : { from: node.description } as DetailsResult & { from: string };
  paid.set(job.nodeId, got);
  let error: string | undefined;
  try {
    got.attributes ??= await deps.details(job, node);
  } catch (err) {
    getGlobalRecorder()?.record(failure(job, 'details', err));
    error = String(err);
  }
  try {
    if (!node.plain_description) got.plain ??= await deps.plain(node.description);
  } catch (err) {
    getGlobalRecorder()?.record(failure(job, 'plain text', err));
    error = String(err);
  }
  return { job, node, error };
}

/** Embed even where a call failed: the text changed, so its search data must follow. */
async function embed(batch: readonly Worked[], deps: DetailsDeps): Promise<Set<string>> {
  try {
    return new Set(await deps.embed(batch.map(w => ({ job: w.job, node: deps.find(w.job) ?? w.node }))));
  } catch (err) {
    for (const w of batch) getGlobalRecorder()?.record(failure(w.job, 'embedding', err));
    return new Set(batch.map(w => w.job.nodeId));
  }
}

interface Outcome { job: DetailsJob; error?: string; again?: boolean }

/** Write one job's result. A text that changed during the calls is worked again. */
function settle(w: Worked, stale: ReadonlySet<string>, deps: DetailsDeps): Outcome | null {
  const now = deps.find(w.job);
  if (!now) return null;
  if (now.description !== w.node.description) { paid.delete(w.job.nodeId); return { job: w.job, again: true }; }
  const error = w.error ?? (stale.has(w.job.nodeId) ? 'The search data was not updated.' : undefined);
  const { from: _from, ...result } = paid.get(w.job.nodeId) ?? { from: '' };
  deps.write(w.job, { ...result, done: !error });
  return { job: w.job, error };
}

/** Write the whole batch and save once. The ids stay held until that save is over, so it doesn't embed them again. */
async function finish(batch: readonly Worked[], stale: ReadonlySet<string>, deps: DetailsDeps): Promise<void> {
  const outcomes: Outcome[] = [];
  const saved = await deps.commit(() => { for (const w of batch) { const o = settle(w, stale, deps); if (o) outcomes.push(o); } });
  const failed = new Map(useDetailsQueueStore.getState().failed.map(j => [j.nodeId, j]));
  for (const w of batch) if (!outcomes.some(o => o.job === w.job)) releaseDetailsHold(w.job.nodeId);
  for (const { job, error, again } of outcomes) {
    if (again) { queue.push(job); continue; }
    releaseDetailsHold(job.nodeId);
    const why = error ?? (saved ? undefined : 'The details could not be saved.');
    if (why) { failed.set(job.nodeId, job); deps.status(job.nodeId, 'error', why); } else { paid.delete(job.nodeId); deps.status(job.nodeId, 'success'); }
  }
  useDetailsQueueStore.setState({ failed: [...failed.values()] });
}

async function drain(deps: DetailsDeps): Promise<void> {
  while (queue.length > 0) {
    const batch: Worked[] = [];
    for (let job = queue.shift(); job; job = queue.shift()) {
      const worked = await work(job, deps);
      if (worked) batch.push(worked); else releaseDetailsHold(job.nodeId);
    }
    if (batch.length > 0) await finish(batch, await embed(batch, deps), deps);
  }
}

/** Put an idea in line. Resolves when the line is empty. An idea already waiting is not queued twice. */
export function enqueueDetails(job: DetailsJob, deps: DetailsDeps): Promise<void> {
  held.add(job.nodeId);
  useDetailsQueueStore.setState({ failed: useDetailsQueueStore.getState().failed.filter(j => j.nodeId !== job.nodeId) });
  if (!queue.some(j => j.nodeId === job.nodeId)) queue.push(job);
  deps.status(job.nodeId, 'pending');
  count();
  running ??= drain(deps)
    .catch((err) => { queue.length = 0; held.clear(); count(); getGlobalRecorder()?.record(failure(job, 'queue', err)); })
    .finally(() => { running = null; });
  return running;
}

/** Tests only. */
export function resetDetailsQueue(): void {
  held.clear(); queue.length = 0; paid.clear(); running = null;
  useDetailsQueueStore.setState({ waiting: 0, failed: [] });
}
