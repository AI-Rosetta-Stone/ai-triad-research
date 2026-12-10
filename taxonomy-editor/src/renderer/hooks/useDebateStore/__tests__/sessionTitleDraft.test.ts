// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1856: the one-line call in createDebate. The draft is requested once for a created debate, with the creation title that equals
// session.title (the value runInteractiveTitleDraft compares to decide whether it may replace the title).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';

const { draft } = vi.hoisted(() => ({ draft: vi.fn(async () => undefined) }));
vi.mock('../shared/debateTitleRun', () => ({ runInteractiveTitleDraft: draft }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn(), setEventContext: vi.fn() }) }));

beforeEach(() => { draft.mockClear(); void mockApi; });

describe('createDebate requests the title draft (t/1856)', () => {
  it('a url debate: called once with the debate model and the creation title that equals session.title', async () => {
    const url = 'https://blogs.microsoft.com/blog/2026/12/08/ai-safety-cant-wait';
    await useDebateStore.getState().createDebate(`Discuss: ${url}`, ['accelerationist', 'safetyist', 'skeptic'], false, 'url', url, '# Title\n\nBody', 'm-debate');
    expect(draft).toHaveBeenCalledTimes(1);
    const [, , model, creationTitle] = draft.mock.calls[0] as unknown as [unknown, unknown, string, string];
    expect(model).toBe('m-debate');
    expect(creationTitle).toBe(useDebateStore.getState().activeDebate!.title);
    expect(creationTitle).toContain('Discuss: https://blogs.microsoft.com');
  });
});
