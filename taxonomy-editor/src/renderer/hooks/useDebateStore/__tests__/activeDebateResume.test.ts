// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/925: the store remembers the open debate's id in sessionStorage so a page refresh resumes it, and
// initDebateSessions reloads it through the PERSONAL loader. A read-only community debate must not be
// remembered: on the next boot it would open as a personal session with communityReadOnly false.
// The harness is imported FIRST so its hoisted mocks register before the store resolves.
import { describe, it, expect, beforeEach } from 'vitest';
import { makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';

describe('active debate id resume (t/925)', () => {
  beforeEach(() => { sessionStorage.clear(); });

  it('does not remember a read-only community debate', () => {
    useDebateStore.getState().loadDebateFromData(makeSession({ id: 'community-1' }), { readOnly: true });
    expect(useDebateStore.getState().activeDebateId).toBe('community-1');
    expect(sessionStorage.getItem('activeDebateId')).toBeNull();
  });

  it('still remembers an editable (personal) debate, so a refresh resumes it', () => {
    useDebateStore.getState().loadDebateFromData(makeSession({ id: 'personal-1' }), { readOnly: false });
    expect(sessionStorage.getItem('activeDebateId')).toBe('personal-1');
  });
});
