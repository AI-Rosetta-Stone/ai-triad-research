// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// @vitest-environment jsdom

// t/3569: the tools the desktop lost when the website's admin tools were hidden, for the desktop,
// a website admin and a website visitor.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { useDesktopOrWebAdmin } from './useDesktopOrWebAdmin';
import { useNavVisibilityContext } from './useNavVisibilityContext';
import { useFeatureFlagStore } from './useFeatureFlags';
import { NAV_ITEMS, getVisibleNavItems } from '../data/navConfig';

const { desktop } = vi.hoisted(() => ({ desktop: { value: false } }));
vi.mock('@bridge', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  isElectronMode: () => desktop.value,
}));

afterEach(cleanup);

describe.each([
  ['the desktop app', true, false, true],
  ['a website admin', false, true, true],
  ['a website visitor', false, false, false],
])('%s (t/3569)', (_who, isDesktop, adminFlag, offered) => {
  const seed = () => {
    desktop.value = isDesktop;
    useFeatureFlagStore.setState({ flags: { 'permission-admin-features': adminFlag } as never });
  };

  it(`desktop-or-website-admin is ${offered}`, () => {
    seed();
    expect(renderHook(() => useDesktopOrWebAdmin()).result.current).toBe(offered);
  });

  it(offered ? 'is offered the Console' : 'is not offered the Console', () => {
    seed();
    const { result } = renderHook(() => useNavVisibilityContext());
    expect(getVisibleNavItems(NAV_ITEMS, result.current).some(i => i.id === 'console')).toBe(offered);
  });
});
