// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { anLabel } from './anLabel';

describe('anLabel: the camp in front of an argument-network id (display only)', () => {
  it('prefixes AN-<n> with the camp designator: ACC, SAF, SKP', () => {
    expect(anLabel('AN-1', 'accelerationist')).toBe('ACC-AN-1');
    expect(anLabel('AN-4', 'safetyist')).toBe('SAF-AN-4');
    expect(anLabel('AN-3', 'skeptic')).toBe('SKP-AN-3');
  });

  it('keeps the number as the debate-wide counter, whatever the camp', () => {
    expect(['AN-1', 'AN-2', 'AN-3', 'AN-4'].map((id, i) => anLabel(id, ['accelerationist', 'accelerationist', 'skeptic', 'safetyist'][i])))
      .toEqual(['ACC-AN-1', 'ACC-AN-2', 'SKP-AN-3', 'SAF-AN-4']);
  });

  it('leaves everything else as it is: other node kinds, non-camp speakers, no speaker, an id already prefixed', () => {
    expect(anLabel('D-3', 'accelerationist')).toBe('D-3');
    expect(anLabel('user-seed-2', 'accelerationist')).toBe('user-seed-2');
    expect(anLabel('AN-7', 'system')).toBe('AN-7');
    expect(anLabel('AN-7', 'moderator')).toBe('AN-7');
    expect(anLabel('AN-7')).toBe('AN-7');
    expect(anLabel('AN-7', null)).toBe('AN-7');
    expect(anLabel('ACC-AN-1', 'accelerationist')).toBe('ACC-AN-1'); // never doubled
    expect(anLabel('AN-', 'skeptic')).toBe('AN-');
    expect(anLabel('AN-12x', 'skeptic')).toBe('AN-12x');
  });
});
