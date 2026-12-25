// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { describe, it, expect } from 'vitest';
import { anLabel } from './anLabel';

const CAMPS = BUILTIN_AI_CONTEXT.camps;

describe('anLabel: the camp in front of an argument-network id (display only)', () => {
  it('prefixes AN-<n> with the camp designator: ACC, SAF, SKP', () => {
    expect(anLabel('AN-1', 'accelerationist', CAMPS)).toBe('ACC-AN-1');
    expect(anLabel('AN-4', 'safetyist', CAMPS)).toBe('SAF-AN-4');
    expect(anLabel('AN-3', 'skeptic', CAMPS)).toBe('SKP-AN-3');
  });

  it('keeps the number as the debate-wide counter, whatever the camp', () => {
    expect(['AN-1', 'AN-2', 'AN-3', 'AN-4'].map((id, i) => anLabel(id, ['accelerationist', 'accelerationist', 'skeptic', 'safetyist'][i], CAMPS)))
      .toEqual(['ACC-AN-1', 'ACC-AN-2', 'SKP-AN-3', 'SAF-AN-4']);
  });

  it('leaves everything else as it is: other node kinds, non-camp speakers, no speaker, an id already prefixed', () => {
    expect(anLabel('D-3', 'accelerationist', CAMPS)).toBe('D-3');
    expect(anLabel('user-seed-2', 'accelerationist', CAMPS)).toBe('user-seed-2');
    expect(anLabel('AN-7', 'system', CAMPS)).toBe('AN-7');
    expect(anLabel('AN-7', 'moderator', CAMPS)).toBe('AN-7');
    expect(anLabel('AN-7', undefined, CAMPS)).toBe('AN-7');
    expect(anLabel('AN-7', null, CAMPS)).toBe('AN-7');
    expect(anLabel('ACC-AN-1', 'accelerationist', CAMPS)).toBe('ACC-AN-1'); // never doubled
    expect(anLabel('AN-', 'skeptic', CAMPS)).toBe('AN-');
    expect(anLabel('AN-12x', 'skeptic', CAMPS)).toBe('AN-12x');
  });
});
