// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3365: what a restart would lose, so the person can be asked first. No Electron import.

export type UnloadReason = 'edits' | 'debate' | 'both' | null;

const EDITS = 'There are unsaved taxonomy edits.';
const DEBATE = 'A debate is still running.';

/** What each window last said about itself (navigation/unloadReason.ts in the page), by webContents id. */
const windows = new Map<number, UnloadReason>();
/** Jobs the main process runs itself: the sentence to show, and whether one is running now. */
const jobs = new Map<string, () => boolean>();
let leaving = false;

export function setWindowReason(id: number, reason: UnloadReason): void { windows.set(id, reason); }
export function registerJob(sentence: string, running: () => boolean): void { jobs.set(sentence, running); }

/** One sentence for each thing that would be lost or stopped. A window that has closed counts for nothing. */
export function workAtRisk(openWindows: number[]): string[] {
  const reasons = openWindows.map((id) => windows.get(id));
  const has = (what: 'edits' | 'debate'): boolean => reasons.some((r) => r === what || r === 'both');
  return [
    ...(has('edits') ? [EDITS] : []),
    ...(has('debate') ? [DEBATE] : []),
    ...[...jobs].filter(([, running]) => running()).map(([sentence]) => sentence),
  ];
}

/** The person has answered for this restart, so the windows are not asked a second time. */
export const approveLeaving = (): void => { leaving = true; };
export const leaveApproved = (): boolean => leaving;
