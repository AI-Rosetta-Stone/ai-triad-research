// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3609: the automatic fact check ran on the debate's model, which can only search the web when it is Gemini.
// It now runs on the fact check's own model first and falls back to the debate's model when that one has no key.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { runInlineFactCheck } from '../shared/argumentNetwork';
import { factCheckUsageModel, isMissingKeyError } from '../shared/factCheckModel';
import { NOT_SEARCHED, NEEDS_SEARCH_KEY, SEARCH_OFF_FOR_DRAFT } from '../shared/factCheckUnsearched';

const recorderMock = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/flight-recorder/index')>();
  return { ...actual, getGlobalRecorder: () => ({ record: recorderMock.record }) };
});

const CLAUDE = 'claude-sonnet-5-5';
// The desktop app's wording, as it reaches the window.
const desktopNoKey = () => new Error("Error invoking remote method 'generate-text-with-search': ActionableError: AI grounded search failed: No Gemini API key configured.");
const node = { id: 'p1', text: 'Ten states passed the measure.', bdi_category: 'belief', specificity: 'precise' } as never;
const run = () => runInlineFactCheck([node], () => useDebateStore.getState() as never, (p: never) => useDebateStore.setState(p), 'entry-1', useDebateStore.getState().activeDebate as never);
const check = () => useDebateStore.getState().activeDebate?.transcript.find((e) => e.type === 'fact-check')?.metadata?.fact_check as Record<string, unknown> | undefined;
const warns = () => recorderMock.record.mock.calls.map((c) => c[0] as { level: string; message: string }).filter((e) => e.level === 'warn').map((e) => e.message);

beforeEach(() => {
  recorderMock.record.mockClear(); mockApi.generateText.mockReset(); mockApi.generateTextWithSearch.mockReset();
  useDebateStore.setState({ activeDebate: makeSession({ phase: 'debate', transcript: [] }) as never, activeDebateId: 'session-1', debateModel: CLAUDE } as never);
  mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed' }) });
});

describe('automatic fact check model (t/3609)', () => {
  it('a Claude debate searches and judges on the fact check model, and records the sources', async () => {
    mockApi.generateTextWithSearch.mockResolvedValue({ text: 'evidence', searchQueries: ['q'], citations: [{ uri: 'https://example.org', title: 'Ex', segments: [] }] });
    await run();
    expect(mockApi.generateTextWithSearch.mock.calls[0]?.[1]).toBe(factCheckUsageModel());
    expect(mockApi.generateText.mock.calls[0]?.[1]).toBe(factCheckUsageModel());
    expect(check()).toMatchObject({ web_search_used: true, web_search_queries: ['q'] });
  });

  it('with no key for that model it tries the debate model, warns, and says the claim is not checked', async () => {
    mockApi.generateTextWithSearch.mockRejectedValueOnce(desktopNoKey()).mockResolvedValueOnce({ text: 'from memory' });
    await run();
    expect(mockApi.generateTextWithSearch.mock.calls.map((c) => c[1])).toEqual([factCheckUsageModel(), CLAUDE]);
    expect(warns().some((m) => m.includes('no API key'))).toBe(true);
    expect(check()).toMatchObject({ explanation: `${NOT_SEARCHED} ${NEEDS_SEARCH_KEY}`, web_search_used: false, model_answer: 'from memory' });
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('with no key for either model the claim is recorded as not checked, not skipped', async () => {
    mockApi.generateTextWithSearch.mockRejectedValue(desktopNoKey());
    await run();
    expect(check()).toMatchObject({ explanation: `${NOT_SEARCHED} ${NEEDS_SEARCH_KEY}`, web_search_used: false });
  });

  it('says a key is needed when the service turns the key down, not when the network fails (t/3612)', async () => {
    mockApi.generateTextWithSearch.mockRejectedValueOnce(new Error('Gemini search grounding error 429: quota'));
    await run();
    expect(check()).toMatchObject({ explanation: `${NOT_SEARCHED} ${NEEDS_SEARCH_KEY}` });
    useDebateStore.setState({ activeDebate: makeSession({ phase: 'debate', transcript: [] }) as never });
    mockApi.generateTextWithSearch.mockRejectedValueOnce(new Error('fetch failed'));
    await run();
    expect(check()).toMatchObject({ explanation: NOT_SEARCHED });
  });

  it('says a key is needed when Tavily turns the key down (t/3614)', async () => {
    mockApi.generateTextWithSearch.mockRejectedValueOnce(new Error('Search the web with Tavily: Tavily API error 401: unauthorized'));
    await run();
    expect(check()).toMatchObject({ explanation: `${NOT_SEARCHED} ${NEEDS_SEARCH_KEY}` });
  });

  it('reads both the desktop and the server wording of a missing key', () => {
    expect(isMissingKeyError(desktopNoKey())).toBe(true);
    expect(isMissingKeyError(new Error('No API key configured for gemini.'))).toBe(true);
    expect(isMissingKeyError(new Error('Gemini search grounding error 500'))).toBe(false);
  });
});

describe('automatic fact check on the author\'s own draft (t/3938)', () => {
  it('asks for no search and no verdict, and the card carries the reason', async () => {
    useDebateStore.setState({ activeDebate: makeSession({ phase: 'debate', transcript: [], use: 'test_draft', debate_model: CLAUDE }) as never });
    await run();
    expect(mockApi.generateTextWithSearch).not.toHaveBeenCalled();
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(check()).toMatchObject({ explanation: `${NOT_SEARCHED} ${SEARCH_OFF_FOR_DRAFT}`, search_off: SEARCH_OFF_FOR_DRAFT });
  });
});
