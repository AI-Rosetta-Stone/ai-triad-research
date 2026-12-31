// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3938: a fact check on the author's own draft says why no web search ran.
import { describe, expect, it, vi } from 'vitest';
import { NOT_SEARCHED, SEARCH_OFF_FOR_DRAFT, recordUnsearched } from '../shared/factCheckUnsearched';

describe('recordUnsearched', () => {
  const claim = { id: 'AN-1', text: 'A claim.' };
  const run = (why?: string) => {
    const addTranscriptEntry = vi.fn();
    const state = { activeDebate: { id: 'd1', argument_network: { nodes: [{ ...claim }], edges: [] } }, addTranscriptEntry };
    recordUnsearched(claim, '', 'a-model', 'd1', () => state, () => {}, why);
    return addTranscriptEntry.mock.calls[0]?.[0].metadata.fact_check.explanation as string;
  };

  it('gives the draft rule as the reason', () => { expect(run(SEARCH_OFF_FOR_DRAFT)).toBe(`${NOT_SEARCHED} ${SEARCH_OFF_FOR_DRAFT}`); });
  it('gives no reason where there is none to give', () => { expect(run()).toBe(NOT_SEARCHED); });
});
