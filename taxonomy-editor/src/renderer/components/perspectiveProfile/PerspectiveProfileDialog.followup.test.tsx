// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1384 follow-up (Quality, p/40#102): what the first test file left unpinned: the opener's variant rule, the 500 px
// starts-closed rule, and the variant radiogroup's roving tabindex.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { usePreferencesStore } from '../../store/preferencesStore';
import { PerspectiveProfileHost } from './PerspectiveProfileHost';
import { closePerspectiveProfile, openPerspectiveProfile, usePerspectiveProfileRequest } from './openPerspectiveProfile';

function Probe({ onRead }: { onRead: (r: ReturnType<typeof usePerspectiveProfileRequest>) => void }) {
  onRead(usePerspectiveProfileRequest());
  return null;
}

const matchMedia = (narrow: boolean) => vi.fn().mockImplementation((q: string) => ({ matches: narrow && q.includes('max-width: 500px'), media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));

beforeEach(() => { act(() => closePerspectiveProfile()); usePreferencesStore.setState({ viewMode: 'simple' }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('openPerspectiveProfile request', () => {
  it('keeps the variant for the Skeptic and drops it for every other camp', () => {
    let last: ReturnType<typeof usePerspectiveProfileRequest> = null;
    render(<Probe onRead={r => { last = r; }} />);
    act(() => openPerspectiveProfile({ camp: 'skeptic', variant: 'critical' }));
    expect(last).toEqual({ camp: 'skeptic', variant: 'critical' });
    act(() => openPerspectiveProfile({ camp: 'safetyist', variant: 'critical' }));
    expect(last).toEqual({ camp: 'safetyist', variant: undefined });
    act(() => openPerspectiveProfile({ camp: 'accelerationist', variant: 'institutional' }));
    expect((last as { variant?: string } | null)?.variant).toBeUndefined();
  });
});

describe('disclosure rows start closed at 500 px and narrower, open above', () => {
  const rows = () => screen.getAllByRole('button').filter(b => b.hasAttribute('aria-controls'));

  it('narrow: all five rows start closed', () => {
    vi.stubGlobal('matchMedia', matchMedia(true));
    render(<PerspectiveProfileHost />);
    act(() => openPerspectiveProfile({ camp: 'accelerationist' }));
    expect(rows()).toHaveLength(5);
    expect(rows().every(r => r.getAttribute('aria-expanded') === 'false')).toBe(true);
  });

  it('wide: all five rows start open', () => {
    vi.stubGlobal('matchMedia', matchMedia(false));
    render(<PerspectiveProfileHost />);
    act(() => openPerspectiveProfile({ camp: 'accelerationist' }));
    expect(rows().every(r => r.getAttribute('aria-expanded') === 'true')).toBe(true);
  });
});

describe('variant radiogroup', () => {
  it('only the checked radio is in the tab order (roving tabindex), and it moves with the selection', () => {
    render(<PerspectiveProfileHost />);
    act(() => openPerspectiveProfile({ camp: 'skeptic' }));
    const tab = () => screen.getAllByRole('radio').map(r => r.getAttribute('tabindex'));
    expect(tab()).toEqual(['0', '-1', '-1']);
    act(() => closePerspectiveProfile());
    act(() => openPerspectiveProfile({ camp: 'skeptic', variant: 'institutional' }));
    expect(tab()).toEqual(['-1', '-1', '0']);
  });
});
