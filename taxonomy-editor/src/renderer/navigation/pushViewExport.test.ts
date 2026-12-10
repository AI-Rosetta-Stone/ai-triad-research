// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1767: the EXPORTED pushView(path, placeKey?) in navigation/index.ts (not subscriber.pushView, which pushView.test.ts covers): it acts on the app's
// navHistory singleton and pushes.
import { describe, it, expect, beforeEach } from 'vitest';
import { navHistory, pushView, replaceCurrentView } from './index';

beforeEach(() => {
  navHistory.replace({ path: '/', placeKey: 'rosetta-stone', label: 'Rosetta Stone' });
  navHistory.push({ path: '/debate/d1', placeKey: 'debate:d1', label: 'Debate: Climate' });
});

describe('navigation/index pushView (t/1767)', () => {
  it('pushes an entry for the same place carrying the new path', () => {
    const before = navHistory.entries().length;
    pushView('/debate/d1?view=report', 'debate:d1');
    expect(navHistory.entries()).toHaveLength(before + 1);
    expect(navHistory.current()).toMatchObject({ path: '/debate/d1?view=report', placeKey: 'debate:d1', label: 'Debate: Climate' });
    navHistory.back();
    expect(navHistory.current()?.path).toBe('/debate/d1');
  });

  it('applies only while placeKey is current', () => {
    const before = navHistory.entries().length;
    pushView('/debate/d1?view=report', 'debate:other');
    expect(navHistory.entries()).toHaveLength(before);
  });

  it('replaceCurrentView still replaces (no new entry)', () => {
    const before = navHistory.entries().length;
    replaceCurrentView('/debate/d1?view=brief', 'debate:d1');
    expect(navHistory.entries()).toHaveLength(before);
    expect(navHistory.current()?.path).toBe('/debate/d1?view=brief');
  });
});
