// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2447 (PI bug): right-click > Fact check failed with "No API key configured for Claude (Anthropic)" for a user whose SELECTED model is a Claude model but who only has a
// free Gemini key. The fact check now runs on its registry usage's model (a Gemini model) and falls back to the selected model, with a WARN, only when the first has no key.
// These drive the real `factCheckSelection` action with a mocked bridge that refuses every Claude call the way the server does (missing_api_key).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { SEARCH_OFF_FOR_DRAFT } from '../shared/factCheckUnsearched';
import { factCheckUsageModel, factCheckModelCandidates, isMissingKeyError, runFactCheckWithKeyFallback } from '../shared/factCheckModel';

const recorderMock = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/flight-recorder/index')>();
  return { ...actual, getGlobalRecorder: () => ({ record: recorderMock.record }) };
});

const CLAUDE = 'claude-sonnet-5-5';
const missingKey = (backend: string) => Object.assign(new Error(`No API key configured for ${backend}. Add one in Settings → API Keys.`), { problem: `No API key configured for ${backend}.` });
const VERDICT = JSON.stringify({ verdict: 'supported', explanation: 'checked', sources: [], finding: 'Accurate.', finding_points: ['Checked.'], limit: 'Only one source.' });

function setup(selected: string) {
  const entry = { id: 'entry-1', timestamp: '2026-05-01T00:00:00.000Z', type: 'statement', speaker: 'accelerationist', content: 'The measure passed in 12 states across the country last year.', taxonomy_refs: [] as string[], metadata: {} };
  useDebateStore.setState({ activeDebate: makeSession({ phase: 'debate', transcript: [entry] }) as never, activeDebateId: 'session-1', debateModel: selected, debateError: null } as never);
  return entry.content;
}
const factCheckEntry = () => useDebateStore.getState().activeDebate?.transcript.find((e) => e.type === 'fact-check');
const warns = () => recorderMock.record.mock.calls.map((c) => c[0] as { level: string; message: string }).filter((e) => e.level === 'warn').map((e) => e.message);

beforeEach(() => { recorderMock.record.mockClear(); mockApi.generateText.mockReset(); });

describe('the fact check resolves its model from its registry usage (t/2447)', () => {
  it('the usage model is a Gemini model from ai-usages.json, tried before the selected one', () => {
    const usage = factCheckUsageModel();
    expect(usage).toMatch(/^gemini/);
    expect(factCheckModelCandidates(CLAUDE)).toEqual([usage, CLAUDE]);
    expect(factCheckModelCandidates(usage!)).toEqual([usage]); // selected = usage: one candidate, no duplicate
  });

  it('REGRESSION: only a Gemini key, Claude selected: the fact check succeeds and never asks Claude', async () => {
    mockApi.generateText.mockImplementation(async (_prompt: string, model?: string) => { if (model === CLAUDE) throw missingKey('Claude (Anthropic)'); return { text: VERDICT }; });
    const claim = setup(CLAUDE);
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    expect(useDebateStore.getState().debateError).toBeNull();
    expect(factCheckEntry()).toBeDefined();
    const models = mockApi.generateText.mock.calls.map((c) => c[1]);
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => m === factCheckUsageModel()), `models asked: ${models.join(', ')}`).toBe(true);
    expect(warns().filter((m) => m.startsWith('Fact check: no API key'))).toEqual([]); // the first candidate worked: no fallback warning
  });

  it('only a Claude key (no Gemini key): falls back to the selected Claude model, with a WARN', async () => {
    mockApi.generateText.mockImplementation(async (_prompt: string, model?: string) => { if (model !== CLAUDE) throw missingKey('Gemini'); return { text: VERDICT }; });
    const claim = setup(CLAUDE);
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    expect(useDebateStore.getState().debateError).toBeNull();
    expect(factCheckEntry()).toBeDefined();
    expect(mockApi.generateText.mock.calls.some((c) => c[1] === CLAUDE)).toBe(true);
    expect(warns().some((m) => /Fact check: no API key for Gemini/.test(m) && m.includes(CLAUDE))).toBe(true);
  });

  it('no key for either: the error names the keys that would work (Gemini first)', async () => {
    mockApi.generateText.mockImplementation(async (_prompt: string, model?: string) => { throw missingKey(model === CLAUDE ? 'Claude (Anthropic)' : 'Gemini'); });
    const claim = setup(CLAUDE);
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    const err = String(useDebateStore.getState().debateError);
    expect(err).toMatch(/Gemini/);
    expect(err).toMatch(/Claude/);
    expect(factCheckEntry()).toBeUndefined();
  });
});

describe('runFactCheckWithKeyFallback (t/2447)', () => {
  it('a non-key error is the caller\'s: not retried on the next model', async () => {
    const run = vi.fn().mockRejectedValue(new Error('provider exploded'));
    await expect(runFactCheckWithKeyFallback(CLAUDE, run)).rejects.toThrow('provider exploded');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('recognises the server\'s missing_api_key text on the problem or the message, and nothing else', () => {
    expect(isMissingKeyError(missingKey('Claude'))).toBe(true);
    expect(isMissingKeyError({ problem: 'No API key configured for Groq.' })).toBe(true);
    expect(isMissingKeyError(new Error('rate limited'))).toBe(false);
    expect(isMissingKeyError(null)).toBe(false);
  });
});

describe('a fact check on the author\'s own draft (t/3938)', () => {
  it('asks for no web search, and the card says why', async () => {
    mockApi.generateText.mockResolvedValue({ text: VERDICT });
    mockApi.generateTextWithSearch.mockClear();
    mockApi.generateText.mockClear();
    const own = 'claude-sonnet-5-6'; // not the fact check's own company, which the draft rule refuses
    const claim = setup(own);
    useDebateStore.setState({ activeDebate: { ...useDebateStore.getState().activeDebate!, use: 'test_draft', debate_model: own } });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    expect(mockApi.generateTextWithSearch).not.toHaveBeenCalled();
    expect(new Set(mockApi.generateText.mock.calls.map(c => c[1]))).toEqual(new Set([own]));
    expect(factCheckEntry()!.metadata).toMatchObject({ fact_check: { search_off: SEARCH_OFF_FOR_DRAFT } });
    expect((factCheckEntry()!.metadata as { fact_check: { explanation: string } }).fact_check.explanation).toBe(`checked ${SEARCH_OFF_FOR_DRAFT}`);
  });
});
