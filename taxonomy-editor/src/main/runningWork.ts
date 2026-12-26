// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3365: what a restart would lose, so the person can be asked first. No Electron import.

export type UnloadReason = 'edits' | 'debate' | 'both' | null;

const EDITS = 'There are unsaved taxonomy edits.';
const DEBATE = 'A debate is still running.';
const DRAFT = 'A change in topic setup is not saved yet.';

/** What each window last said about itself (navigation/unloadReason.ts in the page), by webContents id. */
const windows = new Map<number, UnloadReason>();
/** Jobs the main process runs itself: the sentence to show, and whether one is running now. */
const jobs = new Map<string, () => boolean>();
let leaving = false;
/** Windows the person has agreed to close. */
const closing = new Set<number>();
/** Windows with a topic setup edit waiting to be saved (t/3504). One being saved now is a running step, counted as a job. */
const drafts = new Set<number>();

export function setWindowReason(id: number, reason: UnloadReason): void { windows.set(id, reason); }
export function setDraftWaiting(id: number, waiting: boolean): void { if (waiting) drafts.add(id); else drafts.delete(id); }
export function registerJob(sentence: string, running: () => boolean): void { jobs.set(sentence, running); }

/** One sentence for each thing that would be lost or stopped. A window that has closed counts for nothing. */
export function workAtRisk(openWindows: number[], includeJobs = true): string[] {
  const reasons = openWindows.map((id) => windows.get(id));
  const has = (what: 'edits' | 'debate'): boolean => reasons.some((r) => r === what || r === 'both');
  return [
    ...(has('edits') ? [EDITS] : []),
    ...(has('debate') ? [DEBATE] : []),
    ...(openWindows.some((id) => drafts.has(id)) ? [DRAFT] : []),
    ...(includeJobs ? [...jobs].filter(([, running]) => running()).map(([sentence]) => sentence) : []),
  ];
}

/** The person has answered for this restart, so the windows are not asked a second time. */
export const approveLeaving = (): void => { leaving = true; };
export const leaveApproved = (id?: number): boolean => leaving || (id !== undefined && closing.has(id));

/**
 * t/3504: whether the whole app may quit, asked once about everything in every window and everything the main process runs.
 * A yes covers every window that the quit then closes.
 */
export function mayQuit(openWindows: number[], ask: (detail: string) => boolean): boolean {
  if (leaving) return true;
  const risks = workAtRisk(openWindows);
  if (risks.length === 0) return true;
  if (!ask(risks.join('\n'))) return false;
  approveLeaving();
  return true;
}

/**
 * t/3504: whether window `id` may close. Asks once, with one sentence for each thing that closing it would lose or stop: what
 * the window holds, and, for the last window, what the main process runs (closing it quits the app). Nothing at risk asks
 * nothing. A yes is for that window only.
 */
export function mayClose(id: number, last: boolean, ask: (detail: string) => boolean): boolean {
  if (leaveApproved(id)) return true;
  const risks = workAtRisk([id], last);
  if (risks.length === 0) return true;
  if (!ask(risks.join('\n'))) return false;
  closing.add(id);
  return true;
}
