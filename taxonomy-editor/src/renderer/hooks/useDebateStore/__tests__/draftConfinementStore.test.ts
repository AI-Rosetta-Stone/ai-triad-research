// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { useDebateStore } from '../store';
import { isDraftConfined } from '../../../bridge/draftConfinement';

describe('the store tells the bridge when the open debate is a draft (t/3823)', () => {
  it('follows the open debate', () => {
    useDebateStore.setState({ activeDebate: { id: 'd', use: 'test_draft', transcript: [] } as never });
    expect(isDraftConfined()).toBe(true);
    useDebateStore.setState({ activeDebate: { id: 'd', transcript: [] } as never });
    expect(isDraftConfined()).toBe(false);
    useDebateStore.setState({ activeDebate: null });
    expect(isDraftConfined()).toBe(false);
  });
});
