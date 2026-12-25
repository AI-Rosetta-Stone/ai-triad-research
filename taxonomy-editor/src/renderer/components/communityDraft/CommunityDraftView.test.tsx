// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/924: every state of the community draft review page, in Design's wording (t/924#2, p/25#331).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

const h = vi.hoisted(() => ({ getDraft: vi.fn(), finalize: vi.fn() }));
vi.mock('../../bridge/communityDraftApi', () => ({ getCommunityDraft: h.getDraft, finalizeCommunityDraft: h.finalize }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { CommunityDraftView, draftIdFromPath } from './CommunityDraftView';
import { droppedText, waitPhrase, formatExpiry } from './draftCopy';

const DRAFT = {
  draftId: 'drf_1',
  projection: {
    request: { question: 'Should labs pause?' },
    directAnswer: { text: 'No.', agreement: 'split' },
    questionDrift: { debatedTopic: 'Compute thresholds' },
    campVerdicts: [{ camp: 'acc', verdict: 'A pause freezes safety work.' }, { camp: 'saf', verdict: 'Test first.' }],
  },
  note: 'my note',
  droppedRefs: [] as string[],
  droppedAuthFields: [] as string[],
  expiresAt: '2026-12-03T21:12:00.000Z',
};
const ok = (over: Partial<typeof DRAFT> = {}) => ({ ok: true as const, value: { ...DRAFT, ...over } });

beforeEach(() => {
  h.getDraft.mockReset();
  h.finalize.mockReset();
  window.history.replaceState(null, '', '/community/draft/drf_1');
});
afterEach(() => cleanup());

describe('draftIdFromPath', () => {
  it('reads the id and rejects other paths', () => {
    expect(draftIdFromPath('/community/draft/drf_abc-1')).toBe('drf_abc-1');
    expect(draftIdFromPath('/community/draft/drf_abc-1/')).toBe('drf_abc-1');
    expect(draftIdFromPath('/community/draft/')).toBeNull();
    expect(draftIdFromPath('/community/draft/a/b')).toBeNull();
  });
});

describe('draftCopy', () => {
  it('names only the clauses above zero, singular and plural, ending with the truth sentence', () => {
    expect(droppedText(0, 0)).toBeNull();
    expect(droppedText(3, 2)).toBe("We left out 3 taxonomy references we couldn't match and 2 other items that submissions can't include. What you see here is what will be submitted.");
    expect(droppedText(1, 0)).toBe("We left out 1 taxonomy reference we couldn't match. What you see here is what will be submitted.");
    expect(droppedText(0, 1)).toBe("We left out 1 other item that submissions can't include. What you see here is what will be submitted.");
  });
  it('promises a wait only when the server named one', () => {
    expect(waitPhrase(undefined)).toBe('later');
    expect(waitPhrase(45)).toBe('in 45 seconds');
    expect(waitPhrase(60)).toBe('in 1 minute');
    expect(waitPhrase(130)).toBe('in 3 minutes');
  });
  it('formats the expiry as an absolute date and time', () => {
    expect(formatExpiry('2026-12-03T21:12:00.000Z', 'en-US')).toMatch(/Dec 3, 2026.*\d:12\s?(AM|PM)/);
    expect(formatExpiry('garbage')).toBe('soon');
  });
});

describe('CommunityDraftView states', () => {
  it('signed out: only the sign-in prompt, with both providers, and no draft content', async () => {
    h.getDraft.mockResolvedValue({ ok: false, reason: 'anonymous' });
    render(<CommunityDraftView />);
    expect(await screen.findByText('Sign in to review this draft')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in with GitHub' }).getAttribute('href')).toBe('/api/auth/fresh-login/github?return=%2Fcommunity%2Fdraft%2Fdrf_1'); // t/929: signing in lands back on this draft
    expect(screen.getByRole('link', { name: 'Sign in with Google' }).getAttribute('href')).toBe('/api/auth/fresh-login/google?return=%2Fcommunity%2Fdraft%2Fdrf_1');
    expect(screen.queryByText('Should labs pause?')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('expired and not-found share one message, as an alert', async () => {
    h.getDraft.mockResolvedValue({ ok: false, reason: 'unavailable' });
    render(<CommunityDraftView />);
    expect((await screen.findByRole('alert')).textContent).toBe("This draft has expired or can't be found. Send it again from the app.");
  });

  it('an id the path does not carry is the same unavailable message, with no request', async () => {
    window.history.replaceState(null, '', '/community/draft/');
    render(<CommunityDraftView />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/expired or can't be found/);
    expect(h.getDraft).not.toHaveBeenCalled();
  });

  it('already submitted: the message and no button', async () => {
    h.getDraft.mockResolvedValue({ ok: false, reason: 'already_claimed' });
    render(<CommunityDraftView />);
    expect(await screen.findByText('This draft was already submitted. A moderator will look at it.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the draft: one h1, the question, answer, camps, note, the notice with the absolute expiry, one button', async () => {
    h.getDraft.mockResolvedValue(ok());
    render(<CommunityDraftView />);
    expect(await screen.findByText('Should labs pause?')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Review before you submit');
    expect(screen.getByText('No.')).toBeTruthy();
    expect(screen.getByText('Camps disagree')).toBeTruthy();
    expect(screen.getByText('The debate addressed: Compute thresholds')).toBeTruthy();
    expect(screen.getByText('Accelerationist')).toBeTruthy();
    expect(screen.getByText('A pause freezes safety work.')).toBeTruthy();
    expect(screen.getByText('my note')).toBeTruthy();
    expect(screen.getByText(/This draft was sent from the app\. We can't confirm it matches the answer its sender saw/)).toBeTruthy();
    expect(screen.getByText(/If you don't submit it, it expires on .*2026/)).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Submit for review' })).toBeTruthy();
    expect(screen.queryByText('Not now')).toBeNull();
    expect(screen.queryByText(/different account/)).toBeNull();
  });

  it('shows no note block without a note, and the dropped sentence only above zero', async () => {
    h.getDraft.mockResolvedValue(ok({ note: '', droppedRefs: ['a', 'b'], droppedAuthFields: [] }));
    render(<CommunityDraftView />);
    await screen.findByText('Should labs pause?');
    expect(screen.queryByText('Your note')).toBeNull();
    expect(screen.getByText("We left out 2 taxonomy references we couldn't match. What you see here is what will be submitted.")).toBeTruthy();
  });

  it('submitting: the button is busy and aria-disabled, and a second press does not resubmit', async () => {
    h.getDraft.mockResolvedValue(ok());
    let release!: (v: unknown) => void;
    h.finalize.mockReturnValue(new Promise(r => { release = r; }));
    render(<CommunityDraftView />);
    const button = await screen.findByRole('button', { name: 'Submit for review' });
    fireEvent.click(button);
    const busy = await screen.findByRole('button', { name: 'Submitting…' });
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(busy);
    expect(h.finalize).toHaveBeenCalledTimes(1);
    release({ ok: true, value: { submissionId: 's1' } });
    await screen.findByText('Submitted for review. A moderator will look at it before anything is published.');
  });

  it('success: the status message takes focus, the button is gone and the draft stays visible', async () => {
    h.getDraft.mockResolvedValue(ok());
    h.finalize.mockResolvedValue({ ok: true, value: { submissionId: 's1' } });
    render(<CommunityDraftView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));
    const msg = await screen.findByText('Submitted for review. A moderator will look at it before anything is published.');
    expect(msg.getAttribute('role')).toBe('status');
    expect(msg.getAttribute('tabindex')).toBe('-1');
    await waitFor(() => expect(document.activeElement).toBe(msg));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Should labs pause?')).toBeTruthy(); // read-only copy of what was sent
    expect(screen.queryByText(/This draft was sent from the app/)).toBeNull();
  });

  it.each([
    ['user_cap_reached', undefined, /You have too many submissions waiting for review\. Try again after a moderator has looked at some of them\. This draft stays available until .*2026.*\.$/],
    ['queue_full', 60, /^The review queue is full\. Try again in 1 minute\.$/],
    ['queue_full', undefined, /^The review queue is full\. Try again later\.$/],
    ['failed', undefined, /^Couldn't submit this draft\. Check your connection and try again\.$/],
  ])('a failed submit (%s, retry %s) is an alert and the button stays enabled', async (reason, retryAfterS, text) => {
    h.getDraft.mockResolvedValue(ok());
    h.finalize.mockResolvedValue({ ok: false, reason, retryAfterS });
    render(<CommunityDraftView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(text);
    const button = screen.getByRole('button', { name: 'Submit for review' });
    expect(button.getAttribute('aria-disabled')).toBe('false');
  });

  // Design p/25#334: waiting for the queue or a moderator is neutral; only a failed submit is an error.
  it.each([
    ['user_cap_reached', false],
    ['queue_full', false],
    ['failed', true],
  ])('%s takes the error tint: %s', async (reason, isError) => {
    h.getDraft.mockResolvedValue(ok());
    h.finalize.mockResolvedValue({ ok: false, reason });
    render(<CommunityDraftView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));
    const alert = await screen.findByRole('alert');
    expect(alert.classList.contains('cdv-failure-error')).toBe(isError);
    expect(alert.classList.contains('cdv-failure-neutral')).toBe(!isError);
  });

  it('a finalize that finds the draft expired or claimed replaces the page with that message', async () => {
    h.getDraft.mockResolvedValue(ok());
    h.finalize.mockResolvedValueOnce({ ok: false, reason: 'already_claimed' });
    render(<CommunityDraftView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));
    expect(await screen.findByText('This draft was already submitted. A moderator will look at it.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
