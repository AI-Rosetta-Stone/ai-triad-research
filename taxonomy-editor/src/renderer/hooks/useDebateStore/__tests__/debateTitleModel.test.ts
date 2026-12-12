// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1908: the title draft runs on the debate backend's cheap tier, never the heavy debate model.
import { describe, it, expect, vi } from 'vitest';
import './storeTestHarness';

const draft = vi.hoisted(() => vi.fn(async (_input: { model: string }) => null));
vi.mock('@lib/debate/debateTitle', () => ({ draftDebateTitle: draft }));
import { runInteractiveTitleDraft } from '../shared/debateTitleRun';

const run = async (model: string) => {
  draft.mockClear();
  const state = { communityReadOnly: false, activeDebate: { id: 'd1', source_type: 'url', source_ref: 'https://example.org', source_content: 'x', topic: {} } };
  await runInteractiveTitleDraft(() => state, () => {}, model, 'creation title');
  return draft.mock.calls[0][0].model;
};

describe('runInteractiveTitleDraft model (t/1908)', () => {
  it('a gemini debate drafts on gemini-3.5-flash-lite', async () => { expect(await run('gemini-3.1-pro-preview')).toBe('gemini-3.5-flash-lite'); });
  it('a claude debate stays on its own backend: claude-haiku-4-5, not a gemini model', async () => { expect(await run('claude-sonnet-4-6')).toBe('claude-haiku-4-5'); });
  it('no model at all (undefined or empty) does not throw and is passed through, so creating a debate never fails on it', async () => {
    expect(await run(undefined as unknown as string)).toBeUndefined();
    expect(await run('')).toBe('');
  });
  it('a model the registry does not know is passed through unchanged', async () => { expect(await run('mystery-model-1')).toBe('mystery-model-1'); });
});
