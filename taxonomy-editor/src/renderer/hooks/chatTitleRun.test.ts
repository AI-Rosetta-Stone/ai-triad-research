// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2491: the pure guards of the chat short title (what is stored, what is never stored) and the no-call path for a short topic.
import { describe, it, expect, vi } from 'vitest';

const { generateText } = vi.hoisted(() => ({ generateText: vi.fn() }));
vi.mock('@bridge', () => ({ api: { generateText } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('./useDebateStore/shared/modelConfig', () => ({ getCritiqueModel: (m: string) => m }));

import { CHAT_TITLE_MAX_CHARS, hasShortTitle, withShortTitle, runChatTitleDraft } from './chatTitleRun';

const ai = { title: 'Datacenter rules', provenance: 'ai-drafted', model: 'flash' } as never;
const fallback = { title: 'What requirements...', provenance: 'fallback' } as never;

describe('hasShortTitle', () => {
  it('is true for a stored short title or a human-edited provenance, false otherwise', () => {
    expect(hasShortTitle({})).toBe(false);
    expect(hasShortTitle({ short_title: 'x' })).toBe(true);
    expect(hasShortTitle({ title_provenance: 'human-edited' })).toBe(true);
  });
});

describe('withShortTitle', () => {
  it('stores an AI draft with its provenance and model', () => {
    expect(withShortTitle({}, ai)).toEqual({ short_title: 'Datacenter rules', title_provenance: 'ai-drafted', title_model: 'flash' });
  });
  it('never stores a fallback, or nothing', () => {
    expect(withShortTitle({}, fallback)).toBeNull();
    expect(withShortTitle({}, null)).toBeNull();
  });
  it('an existing short title or a human-edited one wins over the draft', () => {
    expect(withShortTitle({ short_title: 'mine' }, ai)).toBeNull();
    expect(withShortTitle({ title_provenance: 'human-edited' }, ai)).toBeNull();
  });
  it('omits title_model when the draft carries none', () => {
    const r = withShortTitle({}, { title: 'T', provenance: 'ai-drafted' } as never);
    expect(r).not.toBeNull();
    expect('title_model' in r!).toBe(false);
  });
});

describe('runChatTitleDraft', () => {
  it('a topic at or under the cap makes no call and stores nothing', async () => {
    const store = vi.fn();
    await runChatTitleDraft({ id: 'c', topic: 'x'.repeat(CHAT_TITLE_MAX_CHARS), title: 'x' }, 'm', store);
    expect(generateText).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
  });

  it('never throws, even when the store callback rejects (it is void-called by createChat)', async () => {
    generateText.mockResolvedValue({ text: JSON.stringify({ title: 'Datacenter community rules' }) });
    const store = vi.fn().mockRejectedValue(new Error('disk full'));
    await expect(runChatTitleDraft({ id: 'c', topic: 'What requirements should communities place on datacenters, and who decides what counts as enough?', title: 't' }, 'm', store)).resolves.toBeUndefined();
    expect(store).toHaveBeenCalled();
  });
});
