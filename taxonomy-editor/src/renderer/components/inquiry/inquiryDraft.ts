// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1187: an anonymous visitor types a question, presses Ask, and is sent to sign in. Sign-in is a full-page
// round trip, so the question is parked in localStorage (it must survive the provider redirect) and handed back,
// once, to the signed-in page. A stale draft (older than an hour) is dropped.

import { topicKey } from '../../topic/rememberedState';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

const KEY = 'aitriad.inquiry.pendingQuestion';
const MAX_AGE_MS = 60 * 60 * 1000;

interface Stored { question: string; savedAt: number }

export function saveInquiryDraft(question: string, now: number = Date.now()): void {
  try {
    const value: Stored = { question, savedAt: now };
    localStorage.setItem(topicKey(KEY), JSON.stringify(value));
  } catch (err) {
    // Storage unavailable (private mode): the question is simply not kept; sign-in still works.
    getGlobalRecorder()?.record({ type: 'system.error', component: 'inquiry-draft', level: 'warn', message: 'Could not park the question before sign-in', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
}

/** Returns the parked question and clears it; null when there is none, it is blank, or it is stale. */
export function takeInquiryDraft(now: number = Date.now()): string | null {
  try {
    const raw = localStorage.getItem(topicKey(KEY));
    if (raw === null) return null;
    localStorage.removeItem(topicKey(KEY));
    const parsed = JSON.parse(raw) as Partial<Stored>;
    if (typeof parsed.question !== 'string' || typeof parsed.savedAt !== 'number') return null;
    if (now - parsed.savedAt > MAX_AGE_MS) return null;
    return parsed.question.trim() ? parsed.question : null;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'inquiry-draft', level: 'warn', message: 'Unreadable parked question, treated as none', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return null;
  }
}
