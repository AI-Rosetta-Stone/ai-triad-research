// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2384 item 3 (docs/ux/debate-evidence-line.md §2): authors, date and one-liner for a source document, read from the public source card
// (api.getSourceCard, t/2402). A Sources row shows the year and the one-liner; the opened card shows authors, date and the one-liner.
// States: a skeleton while it loads; the text when it arrives; nothing when the server has no card for the id (never an error); and, when the
// call itself fails, one line `Details could not be loaded.` with a Retry button on that row only.

import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { api } from '@bridge';
import type { SourceCardAnswer } from '../../bridge/types';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import './SourceCardDetails.css';

export type SourceCard = Extract<SourceCardAnswer, { available: true }>;
/** `waiting`: the server limited this caller and the row is waiting out its Retry-After before it asks again (t/2909). */
export type SourceCardState = { status: 'loading'; waiting?: boolean } | { status: 'ready'; card: SourceCard | null } | { status: 'failed' };

export const DETAILS_FAILED = 'Details could not be loaded.';
export const DETAILS_WAITING = 'Waiting to try again.';

/** Answers already read this session, by document id, so a row and its card (or a reopened panel) ask once. A failure is not kept: Retry asks again. */
const cache = new Map<string, SourceCard | null>();
const inflight = new Map<string, Promise<SourceCard | null>>();

let running = 0;
const waiting: Array<() => void> = [];

/** The documents whose row is waiting out a rate limit (t/2909), with the rows' subscriptions to it. */
const waitingDocs = new Set<string>();
const waitListeners = new Set<() => void>();
function setWaiting(docId: string, on: boolean): void { if (on ? !waitingDocs.has(docId) : waitingDocs.has(docId)) { if (on) waitingDocs.add(docId); else waitingDocs.delete(docId); waitListeners.forEach(l => l()); } }
function subscribeWaiting(l: () => void): () => void { waitListeners.add(l); return () => { waitListeners.delete(l); }; }

/** Test hook: forget every answer. */
export function resetSourceCardCache(): void { cache.clear(); inflight.clear(); running = 0; waiting.length = 0; waitingDocs.clear(); }

/** t/2906: the source routes limit each caller (30 a minute signed in, 12 anonymous), and a debate cites up to about 65 documents. So the rows ask a few at a time,
 *  and a 429 waits its Retry-After (at most MAX_WAIT_S) and asks again, up to MAX_RATE_RETRIES times; it is never kept as 'no card'. */
export const MAX_CONCURRENT_CARDS = 3;
const MAX_RATE_RETRIES = 2;
const MAX_WAIT_S = 60;
function release(): void { const next = waiting.shift(); if (next) next(); else running -= 1; }

const sleep = (s: number) => new Promise<void>(resolve => { setTimeout(resolve, s * 1000); });
const isRateLimited = (err: unknown): err is { httpStatus: 429; retryAfterS?: number } => (err as { httpStatus?: number })?.httpStatus === 429;

async function askWithRateRetry(docId: string): Promise<SourceCardAnswer> {
  for (let attempt = 0; ; attempt++) {
    try { return await api.getSourceCard(docId); } catch (err) {
      if (!isRateLimited(err) || attempt >= MAX_RATE_RETRIES) throw err;
      getGlobalRecorder()?.record({ type: 'system.error', component: 'source-card-details', level: 'warn', message: `Source card ${docId} is rate limited; asking again after its Retry-After (attempt ${attempt + 1} of ${MAX_RATE_RETRIES})` });
      setWaiting(docId, true);
      try { await sleep(Math.min(err.retryAfterS ?? 5, MAX_WAIT_S)); } finally { setWaiting(docId, false); }
    }
  }
}

/** Runs `askWithRateRetry` in a free slot, at once when one is free (the call starts synchronously), else when one is released. */
function askOnce(docId: string): Promise<SourceCardAnswer> {
  return new Promise<SourceCardAnswer>((resolve, reject) => {
    const run = (): void => { askWithRateRetry(docId).then(resolve, reject).finally(release); };
    if (running < MAX_CONCURRENT_CARDS) { running += 1; run(); } else waiting.push(run);
  });
}

function load(docId: string): Promise<SourceCard | null> {
  const known = inflight.get(docId);
  if (known) return known;
  const p = askOnce(docId).then(a => {
    const card = a.available ? a : null;
    cache.set(docId, card);
    return card;
  }).finally(() => { inflight.delete(docId); });
  inflight.set(docId, p);
  return p;
}

/** The source card of `docId`, fetched once per session. `retry` asks again after a failure. */
export function useSourceCard(docId: string, when = true): { state: SourceCardState; retry: () => void } {
  const [loaded, setState] = useState<SourceCardState>(() => (cache.has(docId) ? { status: 'ready', card: cache.get(docId) ?? null } : { status: 'loading' }));
  const [attempt, setAttempt] = useState(0);
  const isWaiting = useSyncExternalStore(subscribeWaiting, () => waitingDocs.has(docId));
  const state: SourceCardState = loaded.status === 'loading' && isWaiting ? { status: 'loading', waiting: true } : loaded;
  useEffect(() => {
    if (attempt === 0 && cache.has(docId)) { setState({ status: 'ready', card: cache.get(docId) ?? null }); return undefined; }
    if (!when) return undefined; // t/2909: a row that is not on screen yet asks nothing (a long Sources list would pass the per-caller limit)
    let live = true;
    setState({ status: 'loading' });
    load(docId).then(card => { if (live) setState({ status: 'ready', card }); }, (err: unknown) => {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'source-card-details', level: 'warn', message: `Source card could not be loaded for ${docId}; the row shows a retry`,
        error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
      });
      if (live) setState({ status: 'failed' });
    });
    return () => { live = false; };
  }, [docId, attempt, when]);
  const retry = useCallback(() => setAttempt(a => a + 1), []);
  return { state, retry };
}

/** The year of an ISO-style date (`2025-12-01`, `2025`); null when the date is empty or not led by a year. Never invented. */
export function yearOf(date: string | null | undefined): string | null {
  const m = /^(\d{4})(?!\d)/.exec((date ?? '').trim());
  return m ? m[1] : null;
}

/** The one-liner under a Sources row: skeleton, text, nothing, or the failure line with Retry. */
export function SourceOneLiner({ state, retry }: { state: SourceCardState; retry: () => void }) {
  if (state.status === 'loading' && state.waiting) return <span className="scd-waiting" role="status">{DETAILS_WAITING}</span>;
  if (state.status === 'loading') return <span className="scd-skeleton" aria-hidden="true" data-testid="scd-skeleton" />;
  if (state.status === 'failed') {
    return (
      <span className="scd-failed" role="status">
        {DETAILS_FAILED}
        <button type="button" className="scd-retry" onClick={retry} aria-label="Try loading the details again">Retry</button>
      </span>
    );
  }
  return state.card?.one_liner ? <span className="scd-one-liner">{state.card.one_liner}</span> : null;
}

/** The authors and date lines inside the opened card (and the one-liner too, when the row above has not shown it). Renders nothing until there is something to say. */
export function SourceCardFacts({ docId, showOneLiner = true }: { docId: string; showOneLiner?: boolean }) {
  const { state, retry } = useSourceCard(docId);
  if (state.status === 'loading') return <span className="scd-skeleton" aria-hidden="true" />;
  if (state.status === 'failed') return <SourceOneLiner state={state} retry={retry} />;
  const card = state.card;
  if (!card) return null;
  const authors = card.authors.filter(Boolean).join(', ');
  return (
    <>
      {(authors || card.date_published) && (
        <span className="scd-facts">{[authors, card.date_published].filter(Boolean).join(' · ')}</span>
      )}
      {showOneLiner && card.one_liner && <span className="scd-one-liner scd-one-liner--card">{card.one_liner}</span>}
    </>
  );
}

/** True once `ref`'s element has been on screen (latched: a row that scrolled away keeps its answer). Where IntersectionObserver is missing the row counts as on screen. */
export function useSeen(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen) return undefined;
    const el = ref.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { setSeen(true); io.disconnect(); } });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, seen]);
  return seen;
}
