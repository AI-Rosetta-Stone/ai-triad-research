// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3730: what the debate's pause banner says when today's free AI access is used up (Design's lines, p/25#1866), and
// when a Retry can work again. With no reset time from the server the anonLimit.ts lines stand as they are.

import { anonRefusalLine, type AnonRefusal } from '../bridge/anonLimit';
import { isSessionAnonymous } from '../bridge/sessionAnonymity';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

const resetTimes = new Map<string, number>();
/** t/3761: the pauses kept across a reload, by the id of the debate the server refused. The server admits debates one by
 *  one, so another debate may still run. */
const REMEMBERED_KEY = 'taxonomy-editor-free-pool-spent';
type Remembered = Record<string, { resetsAt: number; guest: boolean }>;

function timeText(resets: Date): string {
  const time = resets.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return resets.toDateString() === new Date().toDateString() ? time : `${time} tomorrow`;
}

function spentLine(guest: boolean, resetsAt: number): string {
  const after = timeText(new Date(resetsAt));
  const line = guest
    ? `Free debates are used up for now. Sign in and add your own Gemini key, or try again after ${after}.`
    : `Free AI access is used up for now. Add your own Gemini key, or try again after ${after}.`;
  resetTimes.set(line, resetsAt);
  return line;
}

/** The pause message for a spent free pool. `resetsAt` is the server's, when it sent one. */
export function freePoolSpentLine(refusal: AnonRefusal, resetsAt: unknown): string {
  const resets = new Date(typeof resetsAt === 'string' ? resetsAt : '');
  if (Number.isNaN(resets.getTime())) return anonRefusalLine(refusal);
  return spentLine(isSessionAnonymous(), resets.getTime());
}

/** The remembered pauses whose reset time is still ahead. */
function readRemembered(): Remembered {
  try {
    const saved = JSON.parse(localStorage.getItem(REMEMBERED_KEY) ?? '{}') as Remembered | null;
    return Object.fromEntries(Object.entries(saved ?? {}).filter(([, entry]) => Date.now() < entry?.resetsAt));
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'free-pool-notice', level: 'warn', message: 'Could not read the remembered free-pool pauses', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return {};
  }
}

/** t/3761: keep the pause on the refused debate until the pool resets. Does nothing without a reset time. */
export function rememberSpentPool(debateId: string | undefined, resetsAt: unknown): void {
  const resets = new Date(typeof resetsAt === 'string' ? resetsAt : '').getTime();
  if (!debateId || Number.isNaN(resets)) return;
  try {
    localStorage.setItem(REMEMBERED_KEY, JSON.stringify({ ...readRemembered(), [debateId]: { resetsAt: resets, guest: isSessionAnonymous() } }));
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'free-pool-notice', level: 'warn', debate_id: debateId, message: 'Could not remember that the free pool is spent; a reload will offer Resume', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
}

/** The pause line for a debate that was refused before a reload, built now so 'tomorrow' is right; null once the pool has
 *  reset, or for a different kind of session (a guest who has since signed in). */
export function rememberedSpentPool(debateId: string, guest: boolean): string | null {
  const entry = readRemembered()[debateId];
  return entry && entry.guest === guest ? spentLine(entry.guest, entry.resetsAt) : null;
}

/** Non-null when `message` is a spent-pool pause; `resetsAt` (ms) is null when the server gave no time. */
export function spentPoolNotice(message: string): { guest: boolean; resetsAt: number | null } | null {
  const guest = message.startsWith('Free debates are used up for ');
  if (!guest && !message.startsWith('Free AI access is used up for ')) return null;
  return { guest, resetsAt: resetTimes.get(message) ?? null };
}
