// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3868: an existing draft debate on a model that may not run it shows why where its run controls were.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

vi.mock('./draftParts.flag', () => ({ DRAFT_PARTS_ENABLED: true }));
vi.mock('../../hooks/useTierInfo', () => ({ useTierInfo: () => ({ tier: null, loading: false, refresh: vi.fn() }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }) }));
vi.mock('../../bridge/web-bridge', () => ({ bridgeGet: vi.fn() }));
const keys = vi.hoisted(() => ({ gemini: true, claude: true }) as Record<string, boolean>);
vi.mock('@bridge', () => ({ api: { hasApiKey: vi.fn(async (b: string) => keys[b] === true) } }));
const store = vi.hoisted(() => ({ state: {} as Record<string, unknown>, saveDebate: vi.fn(), set: vi.fn() }));
vi.mock('../../hooks/useDebateStore', () => {
  const hook = (select: (s: unknown) => unknown) => select(store.state);
  hook.getState = () => ({ ...store.state, saveDebate: store.saveDebate });
  hook.setState = store.set;
  return { useDebateStore: hook };
});
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (select: (s: unknown) => unknown) => select({ geminiModel: 'gemini-3.5-flash-lite' }),
  AI_BACKENDS: [{ value: 'gemini' }, { value: 'claude' }],
}));

const { DraftRunGate } = await import('./DraftTierGate');

const show = (debate: Record<string, unknown>, debateModel: string | null) => {
  store.state = { activeDebate: debate, debateModel };
  render(<DraftRunGate debate={debate}><button type="button">Continue</button></DraftRunGate>);
};

beforeEach(() => { store.saveDebate.mockReset(); store.set.mockReset(); });
afterEach(cleanup);

describe('the run controls of a draft debate on a model that is off (t/3868)', () => {
  it('are replaced by the reason, and no switch is offered that would move the draft to another company', async () => {
    show({ use: 'test_draft' }, 'gemini-3.5-flash-lite');
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/turned off for .*You can still read and export it\./);
    await new Promise(r => setTimeout(r, 0));
    expect(screen.queryByRole('button', { name: /^Switch to/ })).toBeNull();
  });

  it('offers the same company\u2019s allowed model and saves it on the debate', async () => {
    show({ use: 'test_draft', speaker_models: { safetyist: 'claude-haiku-4-5' } }, 'claude-haiku-4-5');
    fireEvent.click(await screen.findByRole('button', { name: /^Switch to/ }));
    expect(store.set).toHaveBeenCalledWith(expect.objectContaining({ debateModel: 'claude-sonnet-5-6', activeDebate: expect.objectContaining({ debate_model: 'claude-sonnet-5-6', speaker_models: undefined }) }));
    expect(store.saveDebate).toHaveBeenCalled();
  });

  it.each([['with that company\u2019s key', true], ['without it', false]])('a company with no allowed model says to start a new debate, %s', async (_case, held) => {
    keys.gemini = held;
    show({ use: 'test_draft' }, 'gemini-3.5-flash-lite');
    await new Promise(r => setTimeout(r, 0));
    expect(screen.getByRole('status').textContent).toMatch(/To run this draft with .*Claude.*, start a new Test my draft debate\. You can still read and export it\./);
    expect(screen.queryByRole('button')).toBeNull();
    keys.gemini = true;
  });

  it('asks for the debate\u2019s own company\u2019s key when that company has an allowed model', async () => {
    keys.claude = false;
    show({ use: 'test_draft' }, 'claude-haiku-4-5');
    expect(await screen.findByRole('button', { name: 'Add a key' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('add an Anthropic Claude key');
    keys.claude = true;
  });

  it.each([['an allowed model', { use: 'test_draft' }, 'claude-sonnet-5-6'], ['another kind of debate', { use: 'explore' }, 'gemini-3.5-flash-lite']])('stay with %s', (_case, debate, model) => {
    show(debate, model);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
  });
});
