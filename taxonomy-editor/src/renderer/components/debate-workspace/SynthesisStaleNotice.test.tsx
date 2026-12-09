// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1635: the out-of-date notice: shown with the count, cleared after a regenerate, absent on a community copy, disabled with a reason.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

const mockStore: Record<string, any> = { activeDebate: null, debateGenerating: null, debateError: null, requestSynthesis: vi.fn() };
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign((selector: any) => selector(mockStore), { getState: () => mockStore }),
}));
let anon = false;
vi.mock('./anonReadOnly', () => ({ useAnonReadOnly: () => anon, ANON_READ_ONLY_LINE: 'Sign in to continue.' }));

import { SynthesisStaleNotice, staleNoticeText, shortReason, resetStaleFailures } from './SynthesisStaleNotice';

const e = (id: string, type: string) => ({ id, type, speaker: 'x', content: '' }) as any;
const debate = (extra: object = {}, checks = 2) => ({
  id: 'd1', transcript: [e('a', 'opening'), e('s', 'concluding'), ...Array.from({ length: checks }, (_, i) => e(`f${i}`, 'fact-check'))], ...extra,
}) as any;

beforeEach(() => {
  resetStaleFailures();
  anon = false;
  Object.assign(mockStore, { activeDebate: null, debateGenerating: null, debateError: null, requestSynthesis: vi.fn(async () => {}) });
});

describe('SynthesisStaleNotice', () => {
  it('says how many fact checks came after the synthesis', () => {
    render(<SynthesisStaleNotice debate={debate()} />);
    expect(screen.getByText(/Out of date: 2 fact checks since it was written\./)).toBeTruthy();
    expect(screen.getByText('Regenerating makes one new model call.')).toBeTruthy();
    expect(staleNoticeText(1)).toBe('Out of date: 1 fact check since it was written.');
  });

  it('shows nothing with no fact check since, or on a published community copy', () => {
    const { container, rerender } = render(<SynthesisStaleNotice debate={debate({}, 0)} />);
    expect(container.querySelector('[data-testid="synthesis-stale"]')).toBeNull();
    rerender(<SynthesisStaleNotice debate={debate({ community_metadata: { x: 1 } })} />);
    expect(container.querySelector('[data-testid="synthesis-stale"]')).toBeNull();
  });

  it('calls requestSynthesis and, once the count is 0, clears the row and announces it', async () => {
    mockStore.requestSynthesis = vi.fn(async () => { mockStore.activeDebate = debate({}, 0); });
    mockStore.activeDebate = debate();
    const { container, rerender } = render(<SynthesisStaleNotice debate={debate()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate synthesis' }));
    expect(mockStore.requestSynthesis).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText('Synthesis regenerated')).toBeTruthy());
    rerender(<SynthesisStaleNotice debate={debate({}, 0)} />); // the transcript now has no fact check after the new synthesis
    expect(container.querySelector('[data-testid="synthesis-stale"]')).toBeNull();
    expect(screen.getByText('Synthesis regenerated')).toBeTruthy();
  });

  it('keeps the row with the reason when the regenerate fails', async () => {
    mockStore.activeDebate = debate();
    mockStore.requestSynthesis = vi.fn(async () => { mockStore.debateError = 'rate limited'; });
    render(<SynthesisStaleNotice debate={debate()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate synthesis' }));
    await waitFor(() => expect(screen.getByText(/Couldn't regenerate: rate limited\. Try again\./)).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Regenerate synthesis' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('disables the button with its reason when the debate cannot be continued', () => {
    anon = true;
    render(<SynthesisStaleNotice debate={debate()} />);
    expect((screen.getByRole('button', { name: 'Regenerate synthesis' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Sign in to continue.')).toBeTruthy();
  });

  it('shortens an ActionableError dump to its innermost reason', () => {
    const raw = "Synthesis failed: Error invoking remote method 'generate-text': ActionableError: Goal: Generate text via AI backend Error: AI generation failed: No Gemini API key configured. Inner error: Goal: x Error: No Gemini API key configured. Location: embeddings.generateText Resolve: 1. Set a key.";
    expect(shortReason(raw)).toBe('AI generation failed: No Gemini API key configured');
    expect(shortReason('rate limited')).toBe('rate limited');
    expect(shortReason('')).toBe('the synthesis did not finish');
    expect(shortReason('x'.repeat(300)).length).toBe(120);
  });

  const LONG_RAW = 'Synthesis failed: ActionableError: Goal: Regenerate the synthesis Error: The provider refused the request. Location: synthesis.generate Resolve: 1. Try again later.';
  it('shows the short reason, not the raw dump, when the store reports the failure in debateError', async () => {
    mockStore.activeDebate = debate();
    mockStore.requestSynthesis = vi.fn(async () => { mockStore.debateError = LONG_RAW; });
    render(<SynthesisStaleNotice debate={debate()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate synthesis' }));
    const line = await waitFor(() => { const el = document.querySelector('.syn-stale-fail'); expect(el).toBeTruthy(); return el as HTMLElement; });
    expect(line.textContent).toBe("Couldn't regenerate: The provider refused the request. Try again.");
  });

  it('shows the short reason, not the raw dump, when requestSynthesis throws', async () => {
    mockStore.activeDebate = debate();
    mockStore.requestSynthesis = vi.fn(async () => { throw new Error(LONG_RAW); });
    render(<SynthesisStaleNotice debate={debate()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate synthesis' }));
    const line = await waitFor(() => { const el = document.querySelector('.syn-stale-fail'); expect(el).toBeTruthy(); return el as HTMLElement; });
    expect(line.textContent).toBe("Couldn't regenerate: The provider refused the request. Try again.");
  });

  it('cuts at Location or Resolve alone, and strips the Synthesis failed prefix', () => {
    expect(shortReason('Error: boom. Resolve: do x')).toBe('boom');
    expect(shortReason('Error: boom. Location: a.b')).toBe('boom');
    expect(shortReason('Synthesis failed: plain reason')).toBe('plain reason');
    expect(shortReason('Synthesis failed:   spaced   out ')).toBe('spaced out');
  });
});

describe('the failure line survives a remount (t/1675)', () => {
  const fail = async () => {
    mockStore.activeDebate = debate();
    mockStore.requestSynthesis = vi.fn(async () => { mockStore.debateError = 'rate limited'; });
    const view = render(<SynthesisStaleNotice debate={debate()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate synthesis' }));
    await waitFor(() => expect(screen.getByText(/Couldn't regenerate: rate limited\./)).toBeTruthy());
    return view;
  };
  it('a remount (the panel crossing the narrow breakpoint) shows the same failure line', async () => {
    const view = await fail();
    view.unmount(); cleanup();
    render(<SynthesisStaleNotice debate={debate()} />);
    expect(screen.getByText(/Couldn't regenerate: rate limited\. Try again\./)).toBeTruthy();
  });
  it('another debate does not show it', async () => {
    const view = await fail();
    view.unmount(); cleanup();
    render(<SynthesisStaleNotice debate={debate({ id: 'd2' })} />);
    expect(screen.queryByText(/Couldn't regenerate/)).toBeNull();
  });
  it('starting a new regenerate clears it, and a success keeps it cleared on the next mount', async () => {
    const view = await fail();
    mockStore.requestSynthesis = vi.fn(async () => { mockStore.activeDebate = debate({}, 0); });
    mockStore.debateError = null;
    view.rerender(<SynthesisStaleNotice debate={debate()} />); // the mock store is not reactive: re-select requestSynthesis
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate synthesis' }));
    await waitFor(() => expect(screen.queryByText(/Couldn't regenerate/)).toBeNull());
    view.unmount(); cleanup();
    render(<SynthesisStaleNotice debate={debate()} />);
    expect(screen.queryByText(/Couldn't regenerate/)).toBeNull();
  });
  it('is dropped once nothing is out of date, so a later stale state does not show an old failure', async () => {
    const view = await fail();
    view.rerender(<SynthesisStaleNotice debate={debate({}, 0)} />);
    view.unmount(); cleanup();
    render(<SynthesisStaleNotice debate={debate()} />);
    expect(screen.queryByText(/Couldn't regenerate/)).toBeNull();
  });
});

describe('the kept failure line, more (t/1675 Quality notes)', () => {
  it('a mounted notice handed another debate drops the line of the previous debate, and comes back to its own', async () => {
    mockStore.activeDebate = debate();
    mockStore.requestSynthesis = vi.fn(async () => { mockStore.debateError = 'rate limited'; });
    const view = render(<SynthesisStaleNotice debate={debate()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate synthesis' }));
    await waitFor(() => expect(screen.getByText(/Couldn't regenerate: rate limited/)).toBeTruthy());
    view.rerender(<SynthesisStaleNotice debate={debate({ id: 'd2' })} />);
    expect(screen.queryByText(/Couldn't regenerate/)).toBeNull();
    view.rerender(<SynthesisStaleNotice debate={debate()} />);
    expect(screen.getByText(/Couldn't regenerate: rate limited/)).toBeTruthy();
  });
  it('resetStaleFailures forgets every kept line', async () => {
    mockStore.activeDebate = debate();
    mockStore.requestSynthesis = vi.fn(async () => { mockStore.debateError = 'rate limited'; });
    const view = render(<SynthesisStaleNotice debate={debate()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate synthesis' }));
    await waitFor(() => expect(screen.getByText(/Couldn't regenerate/)).toBeTruthy());
    view.unmount(); cleanup();
    resetStaleFailures();
    render(<SynthesisStaleNotice debate={debate()} />);
    expect(screen.queryByText(/Couldn't regenerate/)).toBeNull();
  });
});
