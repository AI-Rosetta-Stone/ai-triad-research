// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2384 item 3 (docs/ux/debate-evidence-line.md §2): authors, date and one-liner for a source document, read from the public source card
// (api.getSourceCard, t/2402). A Sources row shows the year and the one-liner; the opened card shows authors, date and the one-liner.
// States: a skeleton while it loads; the text when it arrives; nothing when the server has no card for the id (never an error); and, when the
// call itself fails, one line `Details could not be loaded.` with a Retry button on that row only.

import { useCallback, useEffect, useState } from 'react';
import { api } from '@bridge';
import type { SourceCardAnswer } from '../../bridge/types';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import './SourceCardDetails.css';

export type SourceCard = Extract<SourceCardAnswer, { available: true }>;
export type SourceCardState = { status: 'loading' } | { status: 'ready'; card: SourceCard | null } | { status: 'failed' };

export const DETAILS_FAILED = 'Details could not be loaded.';

/** Answers already read this session, by document id, so a row and its card (or a reopened panel) ask once. A failure is not kept: Retry asks again. */
const cache = new Map<string, SourceCard | null>();
const inflight = new Map<string, Promise<SourceCard | null>>();

/** Test hook: forget every answer. */
export function resetSourceCardCache(): void { cache.clear(); inflight.clear(); }

function load(docId: string): Promise<SourceCard | null> {
  const known = inflight.get(docId);
  if (known) return known;
  const p = api.getSourceCard(docId).then(a => {
    const card = a.available ? a : null;
    cache.set(docId, card);
    return card;
  }).finally(() => { inflight.delete(docId); });
  inflight.set(docId, p);
  return p;
}

/** The source card of `docId`, fetched once per session. `retry` asks again after a failure. */
export function useSourceCard(docId: string): { state: SourceCardState; retry: () => void } {
  const [state, setState] = useState<SourceCardState>(() => (cache.has(docId) ? { status: 'ready', card: cache.get(docId) ?? null } : { status: 'loading' }));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (attempt === 0 && cache.has(docId)) { setState({ status: 'ready', card: cache.get(docId) ?? null }); return undefined; }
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
  }, [docId, attempt]);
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
