// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3868: a draft debate is refused at the start of a run when its model may not run it, whatever screen asked.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { COMMUNITY_READ_ONLY_BLOCKED_ACTIONS } from '../store';

vi.mock('../../../components/debate/draftParts.flag', () => ({ DRAFT_PARTS_ENABLED: true }));

const OFF_LINE = /Test my draft is turned off for/;

function load(extra: Record<string, unknown>, debateModel: string) {
  useDebateStore.getState().loadDebateFromData(makeSession({ phase: 'debate', active_povers: ['accelerationist', 'safetyist'], ...extra }), { readOnly: false });
  useDebateStore.setState({ debateModel, debateError: null });
  mockApi.generateText.mockClear().mockResolvedValue({ text: '{}' });
}

const run = (name: (typeof COMMUNITY_READ_ONLY_BLOCKED_ACTIONS)[number]) =>
  (useDebateStore.getState()[name] as unknown as (...args: unknown[]) => Promise<unknown>)('P1');

beforeEach(() => { mockApi.generateText.mockClear(); });

describe('the model rule at the start of a run (t/3868)', () => {
  it.each(COMMUNITY_READ_ONLY_BLOCKED_ACTIONS)('%s asks no AI for a draft on a model that is off', async (name) => {
    load({ use: 'test_draft' }, 'gemini-3.5-flash-lite');
    await run(name);
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(useDebateStore.getState().debateError).toMatch(OFF_LINE);
  });

  it('refuses when only one debater\u2019s own model is off', async () => {
    load({ use: 'test_draft', speaker_models: { safetyist: 'gemini-3.5-flash-lite' } }, 'claude-sonnet-5-6');
    await run('crossRespond');
    expect(useDebateStore.getState().debateError).toMatch(OFF_LINE);
  });

  it('goes by the app\u2019s model when the debate names none', async () => {
    useTaxonomyStore.setState({ geminiModel: 'gemini-3.5-flash-lite' as never });
    load({ use: 'test_draft' }, 'claude-sonnet-5-6');
    useDebateStore.setState({ debateModel: null });
    await run('crossRespond');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(useDebateStore.getState().debateError).toMatch(OFF_LINE);
  });

  it('creates no copy of a draft on a model that is off', async () => {
    mockApi.saveDebateSession.mockClear();
    await expect(useDebateStore.getState().createDebate('Discuss: x', ['accelerationist', 'safetyist'], false, 'document', '', 'The draft.', 'gemini-3.5-flash-lite', 'exploration', undefined, undefined, { use: 'test_draft' }))
      .rejects.toThrow(OFF_LINE);
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
    expect(useDebateStore.getState().debateError).toMatch(OFF_LINE);
  });

  it('refuses a copy that names no model when the app\u2019s is off', async () => {
    useTaxonomyStore.setState({ geminiModel: 'gemini-3.5-flash-lite' as never });
    mockApi.saveDebateSession.mockClear();
    await expect(useDebateStore.getState().createDebate('Discuss: x', ['accelerationist', 'safetyist'], false, 'document', '', 'The draft.', undefined, 'exploration', undefined, undefined, { use: 'test_draft' }))
      .rejects.toThrow(OFF_LINE);
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });

  it('creates another kind of debate on the same model', async () => {
    mockApi.saveDebateSession.mockClear();
    await useDebateStore.getState().createDebate('Discuss: x', ['accelerationist', 'safetyist'], false, 'document', '', 'The text.', 'gemini-3.5-flash-lite', 'exploration', undefined, undefined, { use: 'explore' });
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
  });

  it.each([
    ['a draft on an allowed model', { use: 'test_draft' }, 'claude-sonnet-5-6'],
    ['another kind of debate', { use: 'explore' }, 'gemini-3.5-flash-lite'],
  ])('leaves %s alone', async (_case, extra, model) => {
    load(extra, model);
    await useDebateStore.getState().askQuestion('What about cost?');
    expect(mockApi.generateText).toHaveBeenCalled();
    expect(useDebateStore.getState().debateError ?? '').not.toMatch(OFF_LINE);
  });
});
