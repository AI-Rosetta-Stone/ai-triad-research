// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/924 (t/184): the community draft review page, at /community/draft/<draftId>. A standalone SPA view like the
// public views (index.tsx), but themed: the reader is signed in. The link works for anyone signed in who holds
// it (a draft isn't bound to an account until finalize), so the notice never assumes the reader made it.
// States and wording: Design t/924#2 and p/25#331 (draftCopy.ts). One <h1>, errors role=alert, success
// role=status with focus moved to it, no dialogs, no second button.

import { useEffect, useRef, useState } from 'react';
import { getCommunityDraft, finalizeCommunityDraft, type DraftReview, type DraftFailure } from '../../bridge/communityDraftApi';
import { applyThemeToRoot, getStoredTheme } from '../../utils/theme';
import { DirectAnswerBlock, DebatedTopicLine } from '../inquiry/DirectAnswer';
import { useInquiryCamps } from '../inquiry/useInquiryCamps';
import {
  ALREADY_SUBMITTED_TEXT, SIGN_IN_TEXT, SUCCESS_TEXT, UNAVAILABLE_TEXT,
  droppedText, formatExpiry, noticeText, submitFailureText,
} from './draftCopy';
import './CommunityDraftView.css';
import { pageAddress, pagePath } from '../../lib/siteAddress';

/** The draft id in `/community/draft/<id>`, or null. The server decides whether it is a real id (404 either way). */
export function draftIdFromPath(pathname: string): string | null {
  const m = pathname.match(/^\/community\/draft\/([A-Za-z0-9_-]+)\/?$/);
  return m ? m[1] : null;
}

type Page =
  | { kind: 'loading' }
  | { kind: 'anonymous' }
  | { kind: 'unavailable' }
  | { kind: 'already_claimed' }
  | { kind: 'failed' }
  | { kind: 'draft'; draft: DraftReview; submit: 'idle' | 'submitting' | 'done'; failure: { reason: DraftFailure; retryAfterS?: number } | null };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' ? v as Record<string, unknown> : null);

/** What the page shows of the stored projection. Read defensively: it is server-stored data of a known shape, not trusted markup. */
function readProjection(p: Record<string, unknown>) {
  const question = str(rec(p.request)?.question);
  const da = rec(p.directAnswer);
  const directAnswer = da && str(da.text) ? { text: str(da.text), agreement: str(da.agreement) || undefined } : undefined;
  const debatedTopic = str(rec(p.questionDrift)?.debatedTopic) || undefined;
  const camps = (Array.isArray(p.campVerdicts) ? p.campVerdicts : [])
    .map(rec)
    .filter((c): c is Record<string, unknown> => !!c && !!str(c.verdict))
    .map(c => ({ camp: str(c.camp), verdict: str(c.verdict) }));
  return { question, directAnswer, debatedTopic, camps };
}

/** t/929: the server sends a signed-in visitor back to this exact page (it rebuilds the target from the validated id). */
function signInHref(provider: string, draftId: string): string {
  return pageAddress(`/api/auth/fresh-login/${provider}?return=${encodeURIComponent(`/community/draft/${draftId}`)}`);
}

function SignIn({ draftId }: { draftId: string }) {
  return (
    <section className="cdv-state" aria-labelledby="cdv-signin">
      <p id="cdv-signin" className="cdv-state-text">{SIGN_IN_TEXT}</p>
      <p className="cdv-links">
        <a className="cdv-link" href={signInHref('github', draftId)}>Sign in with GitHub</a>
        <a className="cdv-link" href={signInHref('google', draftId)}>Sign in with Google</a>
      </p>
    </section>
  );
}

export function CommunityDraftView() {
  const [page, setPage] = useState<Page>({ kind: 'loading' });
  const successRef = useRef<HTMLParagraphElement>(null);
  const draftId = draftIdFromPath(pagePath());

  useEffect(() => { applyThemeToRoot(getStoredTheme()); }, []);

  useEffect(() => {
    if (!draftId) { setPage({ kind: 'unavailable' }); return; }
    let cancelled = false;
    void getCommunityDraft(draftId).then(res => {
      if (cancelled) return;
      if (res.ok) { setPage({ kind: 'draft', draft: res.value, submit: 'idle', failure: null }); return; }
      if (res.reason === 'anonymous') setPage({ kind: 'anonymous' });
      else if (res.reason === 'unavailable') setPage({ kind: 'unavailable' });
      else if (res.reason === 'already_claimed') setPage({ kind: 'already_claimed' });
      else setPage({ kind: 'failed' });
    });
    return () => { cancelled = true; };
  }, [draftId]);

  const done = page.kind === 'draft' && page.submit === 'done';
  useEffect(() => { if (done) successRef.current?.focus(); }, [done]);

  async function submit() {
    if (page.kind !== 'draft' || page.submit === 'submitting' || !draftId) return;
    const draft = page.draft;
    setPage({ kind: 'draft', draft, submit: 'submitting', failure: null });
    const res = await finalizeCommunityDraft(draftId);
    if (res.ok) { setPage({ kind: 'draft', draft, submit: 'done', failure: null }); return; }
    if (res.reason === 'anonymous') setPage({ kind: 'anonymous' });
    else if (res.reason === 'unavailable') setPage({ kind: 'unavailable' });
    else if (res.reason === 'already_claimed') setPage({ kind: 'already_claimed' });
    else setPage({ kind: 'draft', draft, submit: 'idle', failure: { reason: res.reason, retryAfterS: res.retryAfterS } });
  }

  return (
    <main className="cdv-root">
      <div className="cdv-column">
        <h1 className="cdv-h1">Review before you submit</h1>
        {page.kind === 'loading' && <p className="cdv-state-text" role="status">Loading the draft…</p>}
        {page.kind === 'anonymous' && draftId && <SignIn draftId={draftId} />}
        {page.kind === 'unavailable' && <p className="cdv-state-text" role="alert">{UNAVAILABLE_TEXT}</p>}
        {page.kind === 'already_claimed' && <p className="cdv-state-text" role="status">{ALREADY_SUBMITTED_TEXT}</p>}
        {page.kind === 'failed' && <p className="cdv-state-text" role="alert">Couldn&rsquo;t load this draft. Check your connection and reload the page.</p>}
        {page.kind === 'draft' && <DraftBody page={page} onSubmit={submit} successRef={successRef} />}
      </div>
    </main>
  );
}

function DraftBody({ page, onSubmit, successRef }: {
  page: Extract<Page, { kind: 'draft' }>;
  onSubmit: () => void;
  successRef: React.RefObject<HTMLParagraphElement | null>;
}) {
  const { draft, submit, failure } = page;
  const { campLabel } = useInquiryCamps();
  const view = readProjection(draft.projection);
  const expiry = formatExpiry(draft.expiresAt);
  const dropped = droppedText(draft.droppedRefs.length, draft.droppedAuthFields.length);
  const failureLine = failure ? submitFailureText(failure.reason, expiry, failure.retryAfterS) : null;
  const busy = submit === 'submitting';
  return (
    <>
      <section className="cdv-section">
        <p className="cdv-label">Question</p>
        <p className="cdv-question">{view.question}</p>
      </section>

      {(view.directAnswer || view.camps.length > 0) && (
        <section className="cdv-section">
          <DirectAnswerBlock directAnswer={view.directAnswer} />
          <DebatedTopicLine question={view.question} debatedTopic={view.debatedTopic} />
          {view.camps.map((c, i) => (
            <div className="cdv-camp" key={`${c.camp}-${i}`}>
              <p className="cdv-camp-name" data-camp={c.camp}>{campLabel(c.camp)}</p>
              <p className="cdv-camp-verdict">{c.verdict}</p>
            </div>
          ))}
        </section>
      )}

      {draft.note && (
        <section className="cdv-section">
          <p className="cdv-label">Your note</p>
          <p className="cdv-note">{draft.note}</p>
        </section>
      )}

      {submit !== 'done' && <p className="cdv-notice">{noticeText(expiry)}</p>}
      {submit !== 'done' && dropped && <p className="cdv-dropped">{dropped}</p>}

      {failureLine && (
        // Wait-and-retry outcomes (too many waiting, queue full) are neutral; only a failed submit takes the error tint (Design p/25#334).
        <p className={`cdv-failure ${failure?.reason === 'failed' ? 'cdv-failure-error' : 'cdv-failure-neutral'}`} role="alert">{failureLine}</p>
      )}

      {submit === 'done' ? (
        <p className="cdv-success" role="status" tabIndex={-1} ref={successRef}>{SUCCESS_TEXT}</p>
      ) : (
        <button type="button" className="cdv-submit" aria-disabled={busy} aria-busy={busy} onClick={onSubmit}>
          {busy ? 'Submitting…' : 'Submit for review'}
        </button>
      )}
    </>
  );
}
