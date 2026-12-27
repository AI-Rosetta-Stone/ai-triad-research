// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3564: the past-edit review's IPC. The logic is in ../reflectionReviewStore.ts; this gives it the real files. */

import { BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import path from 'path';
import { z } from 'zod';
import { compareScope } from '../../../../lib/debate/editWeighing.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { REFLECTION_REVIEW_DIR } from '../../../../lib/debate/reflectionReview/types.js';
import { validatePovNodeIdIn } from '../../../../lib/debate/validateNodeId.js';
import type { Category } from '../../../../lib/debate/taxonomyTypes.js';
import type { TopicContext } from '../../../../lib/topic/index.js';
import { stampNodeAuthorship } from '../../server/storage/editMeta.js';
import { dataFiles, getDataRootPath, readEdgesFile, readTaxonomyFileFor, writeEdgesFile, writeStringAtomic, writeTaxonomyFileFor } from '../fileIO.js';
import { createReflectionReviewStore, type ScopeLost } from '../reflectionReviewStore.js';
import { computeEmbeddings } from '../embeddings.js';
import type { ReviewWriteResult } from '../reflectionReviewTypes.js';
import { trustedHandle } from './trustedHandle.js';

const Id = z.string().min(1).max(200);
const Text = z.object({ label: z.string().max(500), description: z.string().max(20_000) });
const Request = z.object({
  final: Text,
  newIdeas: z.array(Text.extend({ index: z.number().int().min(0) })).max(50),
  editedByPerson: z.boolean(),
});

/**
 * The scope comparison needs the embedder, which is async, so it is made before the write. The write itself checks the disk again;
 * the answer is used only if the change it then makes is the one compared.
 */
async function scopeOf(previous: string | undefined, value: string | undefined): Promise<ScopeLost> {
  if (previous === undefined || value === undefined || previous === value) return () => undefined;
  try {
    const compared = await compareScope(previous, value, (texts) => computeEmbeddings(texts, texts.map((_, i) => `scope-${i}`)));
    return (p, v) => (compared.checked && p === previous && v === value ? compared.lost.length > 0 : undefined);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'reflection-review', level: 'warn',
      message: 'WARN: scope not compared for a reviewed idea (embedder unavailable); the history entry is left unmarked',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return () => undefined;
  }
}

const dir = (): string => path.join(getDataRootPath(), REFLECTION_REVIEW_DIR);

/** The files in the open topic's review folder, for the menu (t/3581). Never fails: the menu must still be built. */
export function reflectionReviewFiles(): string[] {
  try {
    return dataFiles.list(dir()) ?? [];
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'reflection-review', level: 'warn',
      message: 'WARN: the past-edit review folder could not be listed; the menu item is left out',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return [];
  }
}

export function registerReflectionReviewHandlers(ctx: TopicContext): void {
  const store = createReflectionReviewStore({
    list: () => dataFiles.list(dir()) ?? [],
    readReviewFile: (name) => {
      const file = path.join(dir(), name);
      return dataFiles.exists(file) ? JSON.parse(dataFiles.read(file).toString('utf-8').replace(/^\uFEFF/, '')) : null;
    },
    writeReviewFile: (name, data) => writeStringAtomic(path.join(dir(), name), JSON.stringify(data, null, 2) + '\n', 'writeReviewFile'),
    readCamp: (pov) => readTaxonomyFileFor(ctx, pov),
    writeCamp: (pov, data) => writeTaxonomyFileFor(ctx, pov, data),
    readEdges: () => readEdgesFile(),
    writeEdges: (data) => writeEdgesFile(data),
    stamp: (oldNodes, newNodes) => stampNodeAuthorship(oldNodes, newNodes) as typeof newNodes,
    idProblem: (id, category) => {
      const checked = validatePovNodeIdIn(ctx, id, category as Category);
      return checked.valid ? null : (checked.error ?? 'not a valid id');
    },
    now: () => new Date(),
  });

  /** A write leaves every other window's copy old. The calling page reloads itself, keeping its unsaved edits. */
  const tellOthers = (event: IpcMainInvokeEvent, result: ReviewWriteResult): ReviewWriteResult => {
    if (result.status !== 'done') return result;
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.webContents !== event.sender) win.webContents.send('reload-taxonomy');
    }
    return result;
  };

  trustedHandle('list-reflection-reviews', () => store.list());
  trustedHandle('read-reflection-review', (_event, runId: unknown) => store.read(Id.parse(runId)));
  trustedHandle('decide-reflection-review', (_event, runId: unknown, nodeId: unknown, state: unknown) =>
    store.decide(Id.parse(runId), Id.parse(nodeId), z.enum(['kept', 'skipped']).parse(state)));
  trustedHandle('accept-reflection-review', async (event, runId: unknown, nodeId: unknown, request: unknown) => {
    const run = Id.parse(runId), node = Id.parse(nodeId), asked = Request.parse(request);
    const scope = await scopeOf(store.read(run).current[node]?.description, asked.final.description);
    return tellOthers(event, store.accept(run, node, asked, scope));
  });
  trustedHandle('undo-reflection-review', async (event, runId: unknown, nodeId: unknown) => {
    const run = Id.parse(runId), node = Id.parse(nodeId);
    const { current, decisions } = store.read(run);
    const scope = await scopeOf(current[node]?.description, decisions.decisions[node]?.previous?.description);
    return tellOthers(event, store.undo(run, node, scope));
  });
}
