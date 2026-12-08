// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529: the production draft dependency: the shared draftGlossaryTerm (lib/debate/glossaryPass.ts) fed by the debate's transcript
// and a generate that goes through generateTextByUsage('synthesis.glossary'), capturing the token usage for settlement.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const generateTextByUsage = vi.fn();
const loadDebateSession = vi.fn();
vi.mock('../ai/aiBackends.js', () => ({ generateTextByUsage: (...a: unknown[]) => generateTextByUsage(...a) }));
vi.mock('../storage/fileIO.js', () => ({ loadDebateSession: (...a: unknown[]) => loadDebateSession(...a) }));
vi.mock('../logger.js', () => ({ log: { api: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } } }));

import { draftViaSharedPass, GlossaryDraftUnusable } from '../ai/glossaryDraftPass.js';

const transcript = [
  { id: 't0', timestamp: 'x', type: 'opening', speaker: 'prometheus', content: 'We need a Merged Design for the review.' },
  { id: 't1', timestamp: 'x', type: 'statement', speaker: 'sentinel', content: 'The merged design is risky.' },
];

beforeEach(() => { generateTextByUsage.mockReset(); loadDebateSession.mockReset(); loadDebateSession.mockResolvedValue({ transcript, topic: { final: 'T' } }); });

describe('draftViaSharedPass', () => {
  it('drafts through synthesis.glossary with the caller key and returns the usage', async () => {
    generateTextByUsage.mockResolvedValue({ text: JSON.stringify({ definition: 'The plan both sides agreed on.', source_turns: [0, 1] }), servedModel: 'gemini-x', tokenUsage: { inputTokens: 900, outputTokens: 40, totalTokens: 940 } });
    const r = await draftViaSharedPass({ debateId: 'd1', term: 'merged design', turns: [0], apiKey: 'kkkkkkkkkkkk' });
    expect(r.definition).toBe('The plan both sides agreed on.');
    expect(r.source_turns).toEqual([0, 1]);
    expect(r.usage).toEqual({ inputTokens: 900, outputTokens: 40 });
    expect(r.model).toBe('gemini-x');
    expect(generateTextByUsage.mock.calls[0][0]).toBe('synthesis.glossary');
    expect(generateTextByUsage.mock.calls[0][4]).toBe('kkkkkkkkkkkk');
  });

  it('throws GlossaryDraftUnusable with zero usage when the term is not in the debate (no model call)', async () => {
    const err = await draftViaSharedPass({ debateId: 'd1', term: 'unrelated', turns: [] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GlossaryDraftUnusable);
    expect((err as GlossaryDraftUnusable).usage).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(generateTextByUsage).not.toHaveBeenCalled();
  });

  it('carries the usage of a call whose draft failed validation', async () => {
    generateTextByUsage.mockResolvedValue({ text: JSON.stringify({ definition: 'See https://x.example', source_turns: [0] }), servedModel: 'm', tokenUsage: { inputTokens: 500, outputTokens: 20, totalTokens: 520 } });
    const err = await draftViaSharedPass({ debateId: 'd1', term: 'merged design', turns: [] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GlossaryDraftUnusable);
    expect((err as GlossaryDraftUnusable).usage).toEqual({ inputTokens: 500, outputTokens: 20 });
  });

  it('an unusable draft after a call carries the model that answered, so the route prices it at that model (t/1571, Quality survivor)', async () => {
    generateTextByUsage.mockResolvedValue({ text: JSON.stringify({ definition: 'See https://x.example', source_turns: [0] }), servedModel: 'failover-model', tokenUsage: { inputTokens: 500, outputTokens: 20, totalTokens: 520 } });
    const err = await draftViaSharedPass({ debateId: 'd1', term: 'merged design', turns: [] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GlossaryDraftUnusable);
    expect((err as GlossaryDraftUnusable).servedModel).toBe('failover-model');
  });
});
