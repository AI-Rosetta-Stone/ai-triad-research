// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2494: the op-ed short title: what is stored (and never stored), the no-call path for a short headline, and that a rename wins while the call is out.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockApi, mockRecord } = vi.hoisted(() => ({
  mockApi: { loadOpEdSet: vi.fn(), saveOpEdSet: vi.fn(), generateText: vi.fn() },
  mockRecord: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: mockApi }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord }) }));
vi.mock('./useDebateStore/shared/modelConfig', () => ({ getCritiqueModel: (m: string) => m }));

import { firstCompleteMember, titleSourceText, hasShortTitle, withOpEdShortTitle, withHumanTitle, runOpEdTitleDraft, resetOpEdTitleAttempts } from './opedTitleRun';

const LONG = 'Why the containment failure at a closed lab should drive regulation, not open-weight release';
const member = (over: Record<string, unknown> = {}) => ({ pov: 'safetyist', status: 'complete', headline: LONG, subtitle: '', body: 'First paragraph.\n\nSecond paragraph.', ...over });
const setOf = (over: Record<string, unknown> = {}) => ({ set_id: 's1', topic: 'https://example.com/article', params: { model: 'gemini-pro' }, opeds: [member()], ...over });

describe('title source', () => {
  it('uses the first complete voice with a headline, skipping failed ones', () => {
    const set = setOf({ opeds: [member({ status: 'failed', headline: 'X' }), member({ headline: 'Second voice' })] }) as never;
    expect(firstCompleteMember(set)?.headline).toBe('Second voice');
  });
  it('skips a markdown heading: the lede is the first paragraph of prose (a real op-ed opened with "## The 3 a.m. Question")', () => {
    const set = setOf({ opeds: [member({ body: '## The 3 a.m. Question\n\nThe real first paragraph.\n\nSecond.' })] }) as never;
    expect(titleSourceText(set)).toBe(`${LONG}\n\nThe real first paragraph.`);
  });
  it('is the headline plus the first paragraph of the body; empty when no voice finished', () => {
    expect(titleSourceText(setOf() as never)).toBe(`${LONG}\n\nFirst paragraph.`);
    expect(titleSourceText(setOf({ opeds: [member({ status: 'failed' })] }) as never)).toBe('');
  });
});

describe('what is stored', () => {
  const ai = { title: 'Containment, not open weights', provenance: 'ai-drafted', model: 'flash' } as never;
  it('stores an AI draft with provenance and model', () => {
    expect(withOpEdShortTitle(setOf() as never, ai)).toMatchObject({ short_title: 'Containment, not open weights', title_provenance: 'ai-drafted', title_model: 'flash' });
  });
  it('never stores a fallback or nothing; an existing or human-edited short title wins', () => {
    expect(withOpEdShortTitle(setOf() as never, { title: 'cut', provenance: 'fallback' } as never)).toBeNull();
    expect(withOpEdShortTitle(setOf() as never, null)).toBeNull();
    expect(withOpEdShortTitle(setOf({ short_title: 'mine' }) as never, ai)).toBeNull();
    expect(withOpEdShortTitle(setOf({ title_provenance: 'human-edited' }) as never, ai)).toBeNull();
    expect(hasShortTitle({ title_provenance: 'human-edited' })).toBe(true);
  });
  it('a person rename sets a human-edited short title and drops the drafter model', () => {
    const r = withHumanTitle({ topic: 'Mine', short_title: 'AI', title_provenance: 'ai-drafted', title_model: 'flash' }, 'Mine');
    expect(r).toMatchObject({ short_title: 'Mine', title_provenance: 'human-edited' });
    expect('title_model' in r).toBe(false);
  });
});

describe('runOpEdTitleDraft', () => {
  beforeEach(() => { vi.clearAllMocks(); resetOpEdTitleAttempts(); mockApi.saveOpEdSet.mockResolvedValue(undefined); });

  it('drafts and saves a short title for a long headline', async () => {
    mockApi.loadOpEdSet.mockResolvedValue(setOf());
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ title: 'Containment, not open weights' }), servedModel: 'flash' });
    const onStored = vi.fn();
    expect(await runOpEdTitleDraft('s1', onStored)).toBe(true);
    expect(mockApi.generateText).toHaveBeenCalledOnce();
    expect(mockApi.saveOpEdSet.mock.calls[0][0]).toMatchObject({ set_id: 's1', topic: 'https://example.com/article', short_title: 'Containment, not open weights', title_provenance: 'ai-drafted' });
    expect(onStored).toHaveBeenCalledOnce();
  });

  it('a headline at or under the cap, or a set with no finished voice, makes no call', async () => {
    mockApi.loadOpEdSet.mockResolvedValue(setOf({ opeds: [member({ headline: 'x'.repeat(48) })] }));
    expect(await runOpEdTitleDraft('s1')).toBe(false);
    mockApi.loadOpEdSet.mockResolvedValue(setOf({ opeds: [member({ status: 'failed' })] }));
    expect(await runOpEdTitleDraft('s1')).toBe(false);
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('a set that already has a short title is not drafted again', async () => {
    mockApi.loadOpEdSet.mockResolvedValue(setOf({ short_title: 'Mine', title_provenance: 'human-edited' }));
    expect(await runOpEdTitleDraft('s1')).toBe(false);
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('a failed call never throws: nothing is saved and a WARN is recorded', async () => {
    mockApi.loadOpEdSet.mockResolvedValue(setOf());
    mockApi.generateText.mockRejectedValue(new Error('429'));
    expect(await runOpEdTitleDraft('s1')).toBe(false);
    expect(mockApi.saveOpEdSet).not.toHaveBeenCalled();
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'oped-title', level: 'warn' }));
  });

  it('a rename that lands while the call is out wins: the draft is dropped', async () => {
    mockApi.loadOpEdSet
      .mockResolvedValueOnce(setOf())
      .mockResolvedValueOnce(setOf({ short_title: 'My own name', title_provenance: 'human-edited' }));
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ title: 'Containment, not open weights' }) });
    expect(await runOpEdTitleDraft('s1')).toBe(false);
    expect(mockApi.saveOpEdSet).not.toHaveBeenCalled();
  });

  it('a set whose draft failed is not tried again in the same session (no AI call on every open); a reload tries again', async () => {
    mockApi.loadOpEdSet.mockResolvedValue(setOf());
    mockApi.generateText.mockRejectedValue(new Error('429'));
    expect(await runOpEdTitleDraft('s1')).toBe(false);
    const callsAfterFirst = mockApi.generateText.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);
    expect(await runOpEdTitleDraft('s1')).toBe(false);
    expect(await runOpEdTitleDraft('s1')).toBe(false);
    expect(mockApi.generateText.mock.calls.length).toBe(callsAfterFirst);
    resetOpEdTitleAttempts();
    await runOpEdTitleDraft('s1');
    expect(mockApi.generateText.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it('a different set is tried independently', async () => {
    mockApi.loadOpEdSet.mockResolvedValue(setOf());
    mockApi.generateText.mockRejectedValue(new Error('429'));
    await runOpEdTitleDraft('s1');
    const n = mockApi.generateText.mock.calls.length;
    await runOpEdTitleDraft('s2');
    expect(mockApi.generateText.mock.calls.length).toBeGreaterThan(n);
  });
});
