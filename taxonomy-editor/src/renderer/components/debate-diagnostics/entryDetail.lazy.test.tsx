// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1849: importing the entry-detail module pulls in none of the tab graph; the host loads on first mount, and a failed
// load can be retried by remounting.
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { DebateSession } from '../../types/debate';

const state = vi.hoisted(() => ({ evaluated: 0, failFirst: false }));
vi.mock('./EntryDetailHost', () => {
  state.evaluated++;
  if (state.failFirst && state.evaluated === 1) throw new Error('Failed to fetch dynamically imported module');
  return { EntryDetailHost: ({ entryId }: { entryId: string }) => <p>host for {entryId}</p> };
});

import { EntryDetail } from './entryDetail';

const debate = { id: 'd', transcript: [] } as unknown as DebateSession;

describe('EntryDetail loads its host on demand', () => {
  it('evaluates no host module on import, then once on first mount', async () => {
    expect(state.evaluated).toBe(0);
    render(<EntryDetail debate={debate} entryId="e1" host="workspace" hosted />);
    expect(screen.getByText('Loading entry…')).toBeTruthy();
    expect(await screen.findByText('host for e1', {}, { timeout: 10000 })).toBeTruthy();
    expect(state.evaluated).toBe(1);
  });
});
