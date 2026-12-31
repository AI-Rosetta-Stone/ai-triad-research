// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3823: the lead image and round titles are not asked for on a draft debate; both would send it elsewhere.
import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ pickDebateLeadImage: vi.fn(), runDebateRoundTitles: vi.fn() }));
vi.mock('@bridge', () => ({ api: h, setActiveDebateId: vi.fn(), isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('@lib/debate/roundTitles', async (orig) => ({ ...(await orig<object>()), roundTitlesDue: () => true }));

const { runLeadImagePick } = await import('../shared/leadImageRun');
const { runRoundTitles } = await import('../shared/roundTitlesRun');

describe('automatic calls after a synthesis', () => {
  const state = (over: object) => ({ activeDebate: { id: 'd', transcript: [{ type: 'synthesis', metadata: { synthesis: {} } }], ...over } });

  it('are skipped on a draft', async () => {
    await runLeadImagePick(() => state({ use: 'test_draft' }), vi.fn(), 'd');
    await runRoundTitles(() => state({ draft_test: {} }), vi.fn(), 'd');
    expect(h.pickDebateLeadImage).not.toHaveBeenCalled();
    expect(h.runDebateRoundTitles).not.toHaveBeenCalled();
  });

  it('are asked for on an ordinary debate', async () => {
    await runLeadImagePick(() => state({}), vi.fn(), 'd');
    await runRoundTitles(() => state({}), vi.fn(), 'd');
    expect(h.pickDebateLeadImage).toHaveBeenCalled();
    expect(h.runDebateRoundTitles).toHaveBeenCalled();
  });
});
