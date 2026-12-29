// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3709: what a close waits for: a save a window is in the middle of, and an embeddings write. No Electron import.

import { embeddingsBusy } from './embeddingsQueue.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

/** A wait this long gets `Saving, then closing…` (Design t/3708#3). */
export const SLOW_CLOSE_MS = 1_000;
/** A stuck write cannot keep the app open for good. */
export const MAX_CLOSE_WAIT_MS = 30_000;
const POLL_MS = 50;

/** Windows with a save running (a save spans several IPC calls, so only the page knows). */
const saving = new Set<number>();

export function setSaveRunning(id: number, running: boolean): void {
  if (running) saving.add(id);
  else saving.delete(id);
}

/** `whole` is a quit, or the last window closing: the main process's own write ends with the app. */
export const isSaving = (windows: number[], whole: boolean): boolean =>
  windows.some((id) => saving.has(id)) || (whole && embeddingsBusy());

/** Resolves once nothing is saving, or at the upper limit (recorded). `onSlow` runs once, after SLOW_CLOSE_MS. */
export async function waitForSaves(windows: number[], whole: boolean, onSlow: () => void): Promise<void> {
  const started = Date.now();
  let told = false;
  while (isSaving(windows, whole)) {
    const waited = Date.now() - started;
    if (waited >= MAX_CLOSE_WAIT_MS) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'close-guard', level: 'warn',
        message: `Closing without waiting further: a save had not finished after ${MAX_CLOSE_WAIT_MS / 1000} s`,
        data: { windowSaving: windows.some((id) => saving.has(id)), embeddingsBusy: embeddingsBusy() },
      });
      return;
    }
    if (!told && waited >= SLOW_CLOSE_MS) { told = true; onSlow(); }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
