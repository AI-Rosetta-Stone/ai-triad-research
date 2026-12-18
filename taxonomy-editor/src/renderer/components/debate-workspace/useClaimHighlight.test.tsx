// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2614 (Quality on #7930): the gating of the claim highlight (when a card tints, when it only lists), the Show claims toggle's default and per-view isolation, and its off switch.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, render, screen, fireEvent, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Pluggable } from 'unified';
import { createElement } from 'react';
import { useClaimHighlight } from './useClaimHighlight';
import { remarkClaimSentences } from './claimHighlight';
import { claimsViewOfTier, setShowClaims, useShowClaims } from './claimsToggle';
import { ShowClaimsButton } from './ClaimsInStatement';
import { ViewTierContext } from './viewTier';

const CONTENT = 'Open models speed up research a great deal. Nothing else follows this one.';
const META = { my_claims: [{ claim: 'Open models speed up research a great deal.' }] };
const BASE: Pluggable[] = [() => undefined];
const wrap = (tier: 'brief' | 'detailed' | null) => ({ children }: { children: ReactNode }) => createElement(ViewTierContext.Provider, { value: tier }, children);
const run = (over: Partial<Parameters<typeof useClaimHighlight>[0]> = {}, tier: 'brief' | 'detailed' | null = 'detailed') =>
  renderHook(() => useClaimHighlight({
    metadata: META, entryType: 'statement', content: CONTENT, displayContent: CONTENT, structured: false, textMode: true, substantive: true,
    mdSource: CONTENT, findQuery: '', remarkPlugins: BASE, ...over,
  }), { wrapper: wrap(tier) }).result.current;

beforeEach(() => { setShowClaims('brief', false); setShowClaims('transcript', false); });

describe('the claim highlight gating (Quality 1)', () => {
  it('Show claims off: no model and the card keeps its own plugins', () => {
    const r = run();
    expect(r.claimModel).toBeNull();
    expect(r.bodyPlugins).toBe(BASE);
  });
  it('on, a substantive text card showing the statement itself: tints (the claim plugin runs first), model located', () => {
    setShowClaims('transcript', true);
    const r = run();
    expect(r.claimModel?.located).toBe(true);
    expect(r.claimModel?.spans.length).toBe(1);
    expect(r.bodyPlugins).toHaveLength(BASE.length + 1);
    expect((r.bodyPlugins[0] as unknown[])[0]).toBe(remarkClaimSentences);
    expect(r.bodyPlugins[1]).toBe(BASE[0]);
  });
  it.each([
    ['not a substantive statement', { substantive: false }],
    ['not a text tier (Why, How)', { textMode: false }],
  ])('%s: no model at all', (_n, over) => {
    setShowClaims('transcript', true);
    const r = run(over);
    expect(r.claimModel).toBeNull();
    expect(r.bodyPlugins).toBe(BASE);
  });
  it.each([
    ['the Brief shows a shorter text than the statement', { displayContent: 'A shorter brief.' }],
    ['a concluding statement', { entryType: 'concluding' }],
    ['a structured body', { structured: true }],
  ])('%s: the claims are listed, not located, and nothing is tinted', (_n, over) => {
    setShowClaims('transcript', true);
    const r = run(over);
    expect(r.claimModel?.located).toBe(false);
    expect(r.claimModel?.items).toHaveLength(1);
    expect(r.claimModel?.items[0].n).toBeNull();
    expect(r.bodyPlugins).toBe(BASE);
  });
  it('a find shows no tint (the find renders plain text) but the list stays', () => {
    setShowClaims('transcript', true);
    const r = run({ findQuery: 'speed' });
    expect(r.claimModel?.items).toHaveLength(1);
    expect(r.bodyPlugins).toBe(BASE);
  });
  it('a statement with no saved claims has no items and no tint', () => {
    setShowClaims('transcript', true);
    const r = run({ metadata: {} });
    expect(r.claimModel?.items).toEqual([]);
    expect(r.bodyPlugins).toBe(BASE);
  });
});

describe('the Show claims toggle: default and per-view isolation (Quality 2)', () => {
  it('is off by default in both views (a fresh module, before any click)', async () => {
    vi.resetModules();
    const fresh = await import('./claimsToggle');
    const { result } = renderHook(() => [fresh.useShowClaims('brief'), fresh.useShowClaims('transcript')]);
    expect(result.current).toEqual([false, false]);
  });
  it('turning it on in the Brief leaves the Transcript off, and the other way round', () => {
    const { result } = renderHook(() => [useShowClaims('brief'), useShowClaims('transcript')]);
    act(() => setShowClaims('brief', true));
    expect(result.current).toEqual([true, false]);
    act(() => { setShowClaims('brief', false); setShowClaims('transcript', true); });
    expect(result.current).toEqual([false, true]);
  });
  it('the view of a card comes from the text length its view sets: Brief view brief, Transcript view (and outside the workspace) transcript', () => {
    expect([claimsViewOfTier('brief'), claimsViewOfTier('detailed'), claimsViewOfTier(null)]).toEqual(['brief', 'transcript', 'transcript']);
  });
  it('a card in the Brief view follows the Brief toggle only', () => {
    setShowClaims('transcript', true);
    expect(run({}, 'brief').claimModel).toBeNull();
    setShowClaims('brief', true);
    expect(run({}, 'brief').claimModel).not.toBeNull();
  });
});

describe('a second Show claims click turns it off (Quality 3)', () => {
  it('click on, click off: aria-pressed follows and the view state is off again', () => {
    const t = [{ metadata: META }];
    render(<ShowClaimsButton view="transcript" transcript={t} />);
    const b = screen.getByRole('button', { name: 'Show claims' });
    fireEvent.click(b);
    expect(b.getAttribute('aria-pressed')).toBe('true');
    expect(renderHook(() => useShowClaims('transcript')).result.current).toBe(true);
    fireEvent.click(b);
    expect(b.getAttribute('aria-pressed')).toBe('false');
    expect(renderHook(() => useShowClaims('transcript')).result.current).toBe(false);
    expect(renderHook(() => useShowClaims('brief')).result.current).toBe(false);
  });
});
