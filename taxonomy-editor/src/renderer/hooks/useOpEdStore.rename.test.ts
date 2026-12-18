// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2494 (Quality p/418#50): a person's rename of an op-ed is also its short title, 'human-edited', so a later AI draft never overwrites it; the model that drafted the old title is dropped.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockApi } = vi.hoisted(() => ({ mockApi: { listOpEdSets: vi.fn(), loadOpEdSet: vi.fn(), saveOpEdSet: vi.fn() } }));
vi.mock('@bridge', () => ({ api: mockApi }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { useOpEdStore } from './useOpEdStore';

describe('useOpEdStore.renameSet (t/2494)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOpEdStore.setState({ sets: [{ set_id: 's1', topic: 'https://example.com/a', short_title: 'AI title', title_provenance: 'ai-drafted', title_model: 'flash' }] as never });
    mockApi.loadOpEdSet.mockResolvedValue({ set_id: 's1', topic: 'https://example.com/a', short_title: 'AI title', title_provenance: 'ai-drafted', title_model: 'flash', opeds: [] });
    mockApi.saveOpEdSet.mockResolvedValue(undefined);
  });

  it('saves the topic and a human-edited short title, and drops the drafter model', async () => {
    await useOpEdStore.getState().renameSet('s1', 'My own name');
    const saved = mockApi.saveOpEdSet.mock.calls[0][0];
    expect(saved).toMatchObject({ set_id: 's1', topic: 'My own name', short_title: 'My own name', title_provenance: 'human-edited' });
    expect('title_model' in saved).toBe(false);
  });

  it('patches the visible row the same way', async () => {
    await useOpEdStore.getState().renameSet('s1', 'My own name');
    const row = useOpEdStore.getState().sets[0] as unknown as Record<string, unknown>;
    expect(row).toMatchObject({ topic: 'My own name', short_title: 'My own name', title_provenance: 'human-edited' });
    expect('title_model' in row).toBe(false);
  });
});
