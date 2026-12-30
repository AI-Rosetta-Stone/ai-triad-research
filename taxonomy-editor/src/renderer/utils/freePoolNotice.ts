// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3730: what the debate's pause banner says when today's free AI access is used up (Design's lines, p/25#1866), and
// when a Retry can work again. With no reset time from the server the anonLimit.ts lines stand as they are.

import { anonRefusalLine, type AnonRefusal } from '../bridge/anonLimit';
import { isSessionAnonymous } from '../bridge/sessionAnonymity';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

const resetTimes = new Map<string, number>();
/** t/3761: the last pause line and its reset time, kept across a reload. */
const REMEMBERED_KEY = 'taxonomy-editor-free-pool-spent';

function timeText(resets: Date): string {
  const time = resets.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return resets.toDateString() === new Date().toDateString() ? time : `${time} tomorrow`;
}

/** The pause message for a spent free pool. `resetsAt` is the server's, when it sent one. */
export function freePoolSpentLine(refusal: AnonRefusal, resetsAt: unknown): string {
  const resets = new Date(typeof resetsAt === 'string' ? resetsAt : '');
  if (Number.isNaN(resets.getTime())) return anonRefusalLine(refusal);
  const line = isSessionAnonymous()
    ? `Free debates are used up for now. Sign in and add your own Gemini key, or try again after ${timeText(resets)}.`
    : `Free AI access is used up for now. Add your own Gemini key, or try again after ${timeText(resets)}.`;
  resetTimes.set(line, resets.getTime());
  try {
    localStorage.setItem(REMEMBERED_KEY, JSON.stringify({ line, resetsAt: resets.getTime() }));
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'free-pool-notice', level: 'warn', message: 'Could not remember that the free pool is spent; a reload will offer Resume', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
  return line;
}

/** t/3761: the pause line from before a reload, while its reset time is still ahead and it speaks to this kind of session
 *  (a guest who has since signed in gets nothing); otherwise null. */
export function rememberedSpentPool(): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(REMEMBERED_KEY) ?? 'null') as { line?: unknown; resetsAt?: unknown } | null;
    if (!saved || typeof saved.line !== 'string' || typeof saved.resetsAt !== 'number' || Date.now() >= saved.resetsAt) return null;
    resetTimes.set(saved.line, saved.resetsAt);
    return spentPoolNotice(saved.line)?.guest === isSessionAnonymous() ? saved.line : null;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'free-pool-notice', level: 'warn', message: 'Could not read the remembered free-pool pause', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return null;
  }
}

/** Non-null when `message` is a spent-pool pause; `resetsAt` (ms) is null when the server gave no time. */
export function spentPoolNotice(message: string): { guest: boolean; resetsAt: number | null } | null {
  const guest = message.startsWith('Free debates are used up for ');
  if (!guest && !message.startsWith('Free AI access is used up for ')) return null;
  return { guest, resetsAt: resetTimes.get(message) ?? null };
}
