// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1795: the outline's status text names the view that was switched to, and only while that view is shown; Back to another view leaves no stale text.
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { navHistory } from '../../navigation';
import { useDebateViewModel } from './useDebateViewModel';

const activeDebate = { id: 'd1', phase: 'closed', transcript: [{ id: 'a', type: 'statement' }, { id: 'b', type: 'statement' }] } as never;

beforeEach(() => {
  navHistory.push({ path: '/', placeKey: 'rosetta-stone', label: 'Rosetta Stone' });
  navHistory.push({ path: '/debate/d1?view=brief', placeKey: 'debate:d1', label: 'Debate: One' });
});

describe('the view switch announcement', () => {
  it('a user switch announces the new view; Back to the Brief clears it (no stale "Transcript view" while Brief shows)', () => {
    const { result } = renderHook(() => useDebateViewModel(activeDebate, null, 'standard'));
    expect(result.current.view).toBe('brief');
    expect(result.current.announcement).toBe('');
    act(() => result.current.selectView('transcript'));
    expect(result.current.view).toBe('transcript');
    expect(result.current.announcement).toBe('Transcript view, 2 statements');
    act(() => navHistory.back());
    expect(result.current.view).toBe('brief');
    expect(result.current.announcement).toBe('');
  });
});
