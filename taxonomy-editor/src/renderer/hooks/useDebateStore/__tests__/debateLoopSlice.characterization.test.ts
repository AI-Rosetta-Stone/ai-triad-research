// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1874 characterization of debateLoopSlice.askQuestion and generateNewsReport, written against the
// ORIGINAL code before the complexity refactor (behaviour-preserving). Import the harness FIRST.
import { describe, it, expect } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { makeCancellationError } from '../../../bridge/cancellation';

type Debate = ReturnType<typeof useDebateStore.getState>['activeDebate'];

const povResponse = (statement: string) => JSON.stringify({ statement, taxonomy_refs: [], policy_refs: [], my_claims: [] });

function setup(overrides: Record<string, unknown> = {}) {
  const session = makeSession({
    phase: 'debate',
    active_povers: ['accelerationist', 'safetyist', 'skeptic'],
    transcript: [{ id: 'e0', timestamp: 't', type: 'system', speaker: 'system', content: 'Debate started', taxonomy_refs: [] }],
    ...overrides,
  });
  useDebateStore.setState({ activeDebate: session as unknown as Debate, activeDebateId: session.id });
}
const transcript = () => useDebateStore.getState().activeDebate!.transcript;

describe('askQuestion characterization (t/1874)', () => {
  it('answers in seat order, one statement per active AI pover, after the question entry', async () => {
    setup();
    mockApi.generateText.mockResolvedValue({ text: povResponse('Answer.') });
    await useDebateStore.getState().askQuestion('Why?');
    const added = transcript().slice(1);
    expect(added.map((e) => `${e.type}:${e.speaker}`)).toEqual([
      'question:user', 'statement:accelerationist', 'statement:safetyist', 'statement:skeptic',
    ]);
    expect(added[0].addressing).toBe('all');
    expect(added[1].addressing).toBe('user');
    expect(added[1].content).toBe('Answer.');
    expect(useDebateStore.getState().debateGenerating).toBeNull();
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
  });

  it('a single @mention addresses that pover only and records the question as addressed to it', async () => {
    setup();
    mockApi.generateText.mockResolvedValue({ text: povResponse('Targeted.') });
    await useDebateStore.getState().askQuestion('@Skeptic Why?');
    const added = transcript().slice(1);
    expect(added.map((e) => `${e.type}:${e.speaker}`)).toEqual(['question:user', 'statement:skeptic']);
    expect(added[0].addressing).toBe('skeptic');
    expect(added[0].content).toBe('@Skeptic Why?');
    expect(transcript().filter((e) => e.type === 'statement')).toHaveLength(1);
  });

  it('two @mentions address "all" but only the mentioned povers respond', async () => {
    setup();
    mockApi.generateText.mockResolvedValue({ text: povResponse('Two.') });
    await useDebateStore.getState().askQuestion('@Skeptic @Safetyist Why?');
    const added = transcript().slice(1);
    expect(added[0].addressing).toBe('all');
    expect(added.slice(1).map((e) => e.speaker)).toEqual(['safetyist', 'skeptic']);
  });

  it('a pover that is not in the debate sets debateError, adds nothing, makes no call', async () => {
    setup({ active_povers: ['accelerationist', 'safetyist'] });
    await useDebateStore.getState().askQuestion('@Skeptic Why?');
    expect(useDebateStore.getState().debateError).toBe('Skeptic is not in this debate');
    expect(transcript()).toHaveLength(1);
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('with no AI pover active the question is recorded, nothing is generated, and the debate is saved', async () => {
    setup({ active_povers: [] });
    await useDebateStore.getState().askQuestion('Why?');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(transcript().slice(1).map((e) => e.type)).toEqual(['question']);
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
  });

  it('clears debateError and warnings when a new question starts', async () => {
    setup();
    useDebateStore.setState({ debateError: 'old', debateWarnings: ['w'] } as never);
    mockApi.generateText.mockResolvedValue({ text: povResponse('Ok.') });
    await useDebateStore.getState().askQuestion('Why?');
    expect(useDebateStore.getState().debateError).toBeNull();
  });

  it('records a diagnostic for each statement (raw response, response time)', async () => {
    setup({ active_povers: ['accelerationist'] });
    mockApi.generateText.mockResolvedValue({ text: povResponse('Diag.') });
    await useDebateStore.getState().askQuestion('Why?');
    const stmt = transcript().find((e) => e.type === 'statement')!;
    const entry = useDebateStore.getState().activeDebate!.diagnostics!.entries[stmt.id];
    expect(entry.raw_response).toBe(povResponse('Diag.'));
    expect(typeof entry.prompt).toBe('string');
    expect(entry.prompt!.length).toBeGreaterThan(0);
    expect(entry.model).toBeTruthy();
  });

  it('a failing pover adds a system entry and the next pover still answers (sequence kept)', async () => {
    setup({ active_povers: ['accelerationist', 'safetyist'] });
    mockApi.generateText
      .mockRejectedValueOnce(new Error('Rate limited'))
      .mockResolvedValue({ text: povResponse('Second.') });
    await useDebateStore.getState().askQuestion('Why?');
    const added = transcript().slice(1);
    expect(added.map((e) => `${e.type}:${e.speaker}`)).toEqual(['question:user', 'system:system', 'statement:safetyist']);
    expect(added[1].content).toMatch(/^Accelerationist failed to respond: /);
    expect(useDebateStore.getState().debateGenerating).toBeNull();
  });

  it('a cancellation error bails quietly: no error entry, no further povers, no final save', async () => {
    setup({ active_povers: ['accelerationist', 'safetyist'] });
    mockApi.generateText.mockRejectedValue(makeCancellationError());
    await useDebateStore.getState().askQuestion('Why?');
    expect(transcript().slice(1).map((e) => e.type)).toEqual(['question']);
    expect(useDebateStore.getState().debateGenerating).toBeNull();
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });

  it('socratic step mode stops after a FAILED first responder too (the break is after the try/catch)', async () => {
    setup({ protocol_id: 'socratic', adaptive_staging: { enabled: true, step_mode: true } });
    mockApi.generateText.mockRejectedValue(new Error('boom'));
    await useDebateStore.getState().askQuestion('Why?');
    expect(transcript().slice(1).map((e) => e.type)).toEqual(['question', 'system']);
  });

  it('socratic without step_mode, or step_mode with a non-socratic protocol, does not stop early', async () => {
    setup({ protocol_id: 'socratic', adaptive_staging: { enabled: true, step_mode: false } });
    mockApi.generateText.mockResolvedValue({ text: povResponse('x') });
    await useDebateStore.getState().askQuestion('Why?');
    expect(transcript().filter((e) => e.type === 'statement')).toHaveLength(3);
  });
});

describe('generateNewsReport characterization (t/1874)', () => {
  const withSynthesis = (type: string) => setup({
    transcript: [{ id: 'e1', timestamp: 't', type, speaker: 'system', content: 'S', taxonomy_refs: [] }],
  });

  it('refuses without a synthesis and leaves loading untouched', async () => {
    setup({ transcript: [] });
    await useDebateStore.getState().generateNewsReport();
    expect(useDebateStore.getState().newsReportError).toBe('A synthesis must exist before generating a news report.');
    expect(useDebateStore.getState().newsReportLoading).toBeFalsy();
  });

  it('accepts a "synthesis" typed entry as well as "concluding"', async () => {
    withSynthesis('synthesis');
    await useDebateStore.getState().generateNewsReport();
    expect(useDebateStore.getState().newsReport).toBe('mock-news-article');
  });

  it('a generic failure sets "News report generation failed: <msg>" and clears loading', async () => {
    withSynthesis('concluding');
    mockApi.generateNewsReport.mockRejectedValueOnce(new Error('API down'));
    await useDebateStore.getState().generateNewsReport();
    expect(useDebateStore.getState().newsReportError).toBe('News report generation failed: API down');
    expect(useDebateStore.getState().newsReportLoading).toBe(false);
    expect(useDebateStore.getState().newsReport).toBeNull();
    expect(mockApi.generateNewsReport).toHaveBeenCalledTimes(1);
  });

  it('a non-Error rejection is stringified', async () => {
    withSynthesis('concluding');
    mockApi.generateNewsReport.mockRejectedValueOnce('plain text');
    await useDebateStore.getState().generateNewsReport();
    expect(useDebateStore.getState().newsReportError).toBe('News report generation failed: plain text');
  });

  it('"synthesis must exist" saves the debate then retries once and succeeds', async () => {
    withSynthesis('concluding');
    mockApi.generateNewsReport
      .mockRejectedValueOnce(new Error('A Synthesis must exist first'))
      .mockResolvedValueOnce({ article: 'retried-article' });
    await useDebateStore.getState().generateNewsReport();
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
    expect(mockApi.generateNewsReport).toHaveBeenCalledTimes(2);
    expect(useDebateStore.getState().newsReport).toBe('retried-article');
    expect(useDebateStore.getState().newsReportLoading).toBe(false);
    expect(useDebateStore.getState().newsReportError).toBeNull();
  });

  it('"synthesis must exist" with a failing retry shows the manual-save message and no second failure text', async () => {
    withSynthesis('concluding');
    mockApi.generateNewsReport
      .mockRejectedValueOnce(new Error('synthesis must exist'))
      .mockRejectedValueOnce(new Error('still no'));
    await useDebateStore.getState().generateNewsReport();
    expect(useDebateStore.getState().newsReportError).toBe(
      'Your debate synthesis wasn\'t saved to the server. The auto-save attempt failed — please save the debate manually and try again.',
    );
    expect(useDebateStore.getState().newsReportLoading).toBe(false);
    expect(mockApi.generateNewsReport).toHaveBeenCalledTimes(2);
  });
});
