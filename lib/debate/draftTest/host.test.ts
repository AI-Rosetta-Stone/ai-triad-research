// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../embeddings/onnxEmbedding.js', () => ({ computeEmbeddings: vi.fn(async (texts: string[]) => texts.map(() => [1, 0])), countTokens: vi.fn(async () => 1), MAX_SEQ_LENGTH: 256 }));

import { BUILTIN_AI_CONTEXT } from '../../topic/builtinContext.js';
import { POVER_INFO } from '../poverInfo.js';
import type { TopicTaxonomy } from '../taxonomyLoader.js';
import { assertDraftCompany, draftModelAccess, draftReadTokens, draftCamps, draftGrounding, draftUsesTaxonomy } from './host.js';
import { localNodeSelection } from './nodeSelection.js';
import { splitDraft, withSectionHeading } from './parts.js';
import { getModelCapabilities, loadModelRegistry } from '../../ai-client/index.js';
import { paidReply, spendLedger } from './spendLedger.js';
import type { TokenUsage } from '../../ai-client/types.js';
import { draftCacheMarks } from './cacheMarks.js';

const soulFor = (camp: string) => POVER_INFO[camp as keyof typeof POVER_INFO];
const node = (id: string, label: string) => ({ id, label, category: 'Beliefs', description: `About ${label}.`, parent_id: null, children: [] });

describe('draft host', () => {
  it('gives each camp of the topic the ordinary opening line and its soul', () => {
    const camps = draftCamps(BUILTIN_AI_CONTEXT, soulFor);
    expect(camps.map(c => c.id)).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(camps[1].viewpoint).toBe(`You are ${POVER_INFO.safetyist.label}, an AI debater representing the ${POVER_INFO.safetyist.pov} perspective on ${BUILTIN_AI_CONTEXT.domainPhrase}.`);
    expect(camps[1].soul.value_hierarchy).toBe(POVER_INFO.safetyist.value_hierarchy);
  });

  it('leaves the taxonomy ideas out on Gemini Flash-Lite only, by the registry backend (t/3834)', () => {
    const registry = { models: [{ id: 'gemini-3.5-flash-lite', backend: 'gemini' }, { id: 'gemini-3.8-flash', backend: 'gemini' }, { id: 'claude-sonnet-5-6', backend: 'claude' }, { id: 'hosted-flash-lite', backend: 'groq' }] } as never;
    const given = (model: string) => draftUsesTaxonomy(model, registry);
    expect(['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'claude-sonnet-5-6', 'hosted-flash-lite'].map(given)).toEqual([false, true, true, true]);
  });

  it('selects once per camp and text, lays the nodes out, and retries a selection that failed', async () => {
    let fail = true;
    const select = vi.fn(async () => {
      if (fail) { fail = false; throw new Error('down'); }
      return { povNodes: [node('saf-beliefs-001', 'Oversight')], situationNodes: [] } as never;
    });
    const grounding = draftGrounding(BUILTIN_AI_CONTEXT, select);
    await expect(grounding('safetyist', 'a part')).rejects.toThrow('down');
    expect(await grounding('safetyist', 'a part')).toContain('saf-beliefs-001');
    await grounding('safetyist', 'a part');
    await grounding('safetyist', 'another part');
    expect(select).toHaveBeenCalledTimes(3);
  });

  it('drops retired situations and the fields a draft reply does not have, and stars no policy', async () => {
    const situation = (id: string, description: string) => ({ id, label: id, description, parent_id: null });
    const block = await draftGrounding(BUILTIN_AI_CONTEXT, async () => ({
      povNodes: [node('saf-beliefs-001', 'Oversight'), { ...node('saf-beliefs-009', 'Gone'), description: '[DEPRECATED] Old.' }],
      situationNodes: [situation('sit-001', 'Live.'), situation('sit-154', '[DEPRECATED] Old.')],
      policyRegistry: [{ id: 'pol-001', action: 'Fund retraining.', source_povs: ['skeptic'] }],
      nodeScores: new Map([['saf-beliefs-001', 0.9]]),
    }) as never)('safetyist', 'a part');
    expect(block).toContain('sit-001');
    expect(block).not.toContain('sit-154');
    expect(block).not.toContain('saf-beliefs-009');
    expect(block).not.toContain('_refs');
    expect(block).toContain('  [pol-001]');
    expect(block).not.toContain('★ [pol-');
  });

  it('matches a part under the section heading it sits below', () => {
    const parts = splitDraft('# Appeals\n\nA refusal can be appealed.\n\nThe appeal is free.');
    expect(withSectionHeading(parts, 'P1')).toBe(parts[0].text);
    expect(withSectionHeading(parts, 'P2')).toBe('# Appeals\nThe appeal is free.');
  });

  it('keeps a ledger and refuses a call that could pass the cap', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'draft-ledger-')), 'ledger.jsonl');
    const price = (_model: string, u: TokenUsage) => ((u.promptTokens ?? 0) + (u.completionTokens ?? 0)) / 20_000;
    const first = spendLedger(file, 1, price);
    expect(first.refuses('m', 'x'.repeat(2500))).toBeUndefined(); // 1000 in + 16384 worst out = $0.87
    first.record({}, 'm', 'x', { inputTokens: 5000, outputTokens: 1000 });
    const later = spendLedger(file, 1, price);
    expect(later.spent()).toBeCloseTo(0.3);
    expect(later.refuses('m', 'x'.repeat(2500))).toMatch(/past the cap/);
    later.record({}, 'm', 'x'.repeat(2500), undefined); // a failed call is charged the worst case
    expect(later.spent()).toBeCloseTo(1.169);
    expect(spendLedger(file, 9, () => undefined).refuses('m', 'x')).toMatch(/no price/);
    // A call allowed a longer reply is weighed at that length: 100,000 out is $5 here.
    expect(spendLedger(path.join(path.dirname(file), 'long.jsonl'), 1, price).refuses('m', 'x', 100_000)).toMatch(/past the cap/);
  });

  // A price in the shape of Claude's: stored text above the input price, re-read text far below it.
  const claudeLike = (_model: string, u: TokenUsage) => ((u.promptTokens ?? 0) + (u.cachedTokens ?? 0) / 20 + (u.cacheWriteTokens ?? 0) * 1.25 + (u.completionTokens ?? 0)) / 100_000;
  const MARKED = '=== THE WHOLE DRAFT (background) ===\nd\n=== END THE WHOLE DRAFT (background) ===\n\nPURPOSE: TEST A DRAFT, a task';

  it('counts the stored and re-read input of a reply (t/4017)', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'draft-ledger-')), 'ledger.jsonl');
    const ledger = spendLedger(file, 9, claudeLike);
    ledger.record({}, 'm', MARKED, { inputTokens: 1000, outputTokens: 2000, cachedTokens: 40_000, cacheWriteTokens: 8000 });
    expect(ledger.spent()).toBeCloseTo((1000 + 40_000 / 20 + 8000 * 1.25 + 2000) / 100_000);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ inputTokens: 1000, cachedTokens: 40_000, cacheWriteTokens: 8000 });
  });

  it('weighs a marked prompt against the cap at the price of storing it (t/4017)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-ledger-'));
    const prompt = MARKED + 'x'.repeat(250_000);
    const input = Math.ceil(prompt.length / 2.5);
    const ledger = spendLedger(path.join(dir, 'a.jsonl'), 1.3, claudeLike);
    // As plain input it would be about $1.16; stored it is about $1.41.
    expect(ledger.refuses('m', 'x'.repeat(prompt.length))).toBeUndefined();
    expect(ledger.refuses('m', prompt)).toMatch(/past the cap/);
    ledger.record({}, 'm', prompt, undefined);
    expect(ledger.spent()).toBeCloseTo((input * 1.25 + 16_384) / 100_000);
  });

  it('sends the marks with a prompt that carries the draft, and none with another (t/4017)', async () => {
    const seen: (number[] | undefined)[] = [];
    const adapter = { generateText: async (_p: string, _m: string, o?: { cachePrefixEnds?: number[] }) => { seen.push(o?.cachePrefixEnds); return 'ok'; } };
    const ledger = spendLedger(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'draft-ledger-')), 'l.jsonl'), 9, claudeLike);
    for (const prompt of [MARKED, 'no draft here']) await paidReply(prompt, 'm', adapter, ledger, new AbortController(), {});
    expect(seen).toEqual([draftCacheMarks(MARKED), []]);
    expect(seen[0]).toHaveLength(1);
  });

  const newLedgerFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'draft-ledger-')), 'ledger.jsonl');
  const perModel = (model: string, u: TokenUsage) => ((u.promptTokens ?? 0) + (u.completionTokens ?? 0)) / (model === 'cheap' ? 200_000 : 20_000);
  const sends = (reply: () => Promise<string>, sent = true) => {
    let calls = 0;
    return {
      usageTotals: () => [{ model: 'm', apiModelId: 'm', backend: 'b', calls, callsWithoutUsage: 0, failedCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0 }],
      generateText: async (_prompt: string, _model: string, options?: { onUsage?: (u: { inputTokens: number; outputTokens: number; model: string }) => void }) => {
        if (sent) calls += 1;
        if (sent && reply !== never) options?.onUsage?.({ inputTokens: 1000, outputTokens: 1000, model: 'm' });
        return reply();
      },
    };
  };
  const never = async (): Promise<string> => { throw new Error('no answer'); };

  it('prices each call, and weighs it against the cap, by the model it goes to', async () => {
    const ledger = spendLedger(newLedgerFile(), 0.5, perModel);
    expect(ledger.refuses('cheap', 'x')).toBeUndefined();
    expect(ledger.refuses('dear', 'x')).toMatch(/past the cap/);
    await paidReply('x', 'cheap', sends(async () => 'ok'), ledger, new AbortController(), {});
    expect(ledger.spent()).toBeCloseTo(0.01);
    const stop = new AbortController();
    await expect(paidReply('x', 'dear', sends(async () => 'ok'), ledger, stop, {})).rejects.toThrow(/past the cap/);
    expect(stop.signal.aborted).toBe(true);
  });

  it('charges a cut-off reply what it used, a lost one the worst case, and one never sent nothing', async () => {
    const ledger = spendLedger(newLedgerFile(), undefined, perModel);
    const cutOff = async (): Promise<string> => { throw new Error('Response truncated at provider output limit'); };
    await expect(paidReply('x', 'dear', sends(cutOff), ledger, new AbortController(), {}, 65_536)).rejects.toThrow(/truncated/);
    expect(ledger.spent()).toBeCloseTo(0.1); // 1000 in + 1000 out
    await expect(paidReply('x', 'dear', sends(async () => { throw new Error('No API key'); }, false), ledger, new AbortController(), {}, 65_536)).rejects.toThrow(/No API key/);
    expect(ledger.spent()).toBeCloseTo(0.1);
    await expect(paidReply('x', 'dear', sends(never), ledger, new AbortController(), {}, 65_536)).rejects.toThrow(/no answer/);
    expect(ledger.spent()).toBeCloseTo(0.1 + 65_537 / 20_000);
  });

  it('sends the output room asked for, to the named model only', async () => {
    const sent: unknown[] = [];
    const adapter = { generateText: async (_prompt: string, model: string, options?: object) => { sent.push({ model, ...options }); return 'ok'; } };
    await paidReply('x', 'dear', adapter, spendLedger(newLedgerFile(), undefined, perModel), new AbortController(), {}, 65_536);
    expect(sent).toEqual([expect.objectContaining({ model: 'dear', noFallback: true, maxTokens: 65_536 })]);
  });

  it('weighs a call against the cap at the output room it asks for', async () => {
    const ledger = spendLedger(newLedgerFile(), 1, perModel);
    await expect(paidReply('x', 'dear', sends(async () => 'ok'), ledger, new AbortController(), {}, 65_536)).rejects.toThrow(/past the cap/);
    await expect(paidReply('x', 'dear', sends(async () => 'ok'), ledger, new AbortController(), {})).resolves.toBe('ok');
  });

  it('gives the summary and check calls the model\'s own output room, up to 65,536', () => {
    const registry = loadModelRegistry(path.resolve(__dirname, '../../..'));
    expect(draftReadTokens(getModelCapabilities(registry, 'gemini-3.8-flash').maxOutputTokens)).toBe(65_536);
    expect(draftReadTokens(128_000)).toBe(65_536);
    expect(draftReadTokens(16_384)).toBe(16_384);
    expect(draftReadTokens(undefined)).toBeUndefined();
  });

  it('offers Test my draft only on a model the registry marks', () => {
    const registry = { models: [{ id: 'a', draft_test: 'passed' }, { id: 'b', draft_test: 'untested' }, { id: 'c' }, { id: 'd', draft_test: 'yes' }] };
    expect(['a', 'b', 'c', 'd', 'discovered'].map(m => draftModelAccess(m, registry))).toEqual(['passed', 'untested', 'off', 'off', 'off']);
    expect(draftModelAccess('a', null)).toBe('off');
  });

  it('refuses a company the author did not keep', () => {
    const test = { parts: [], agenda: [], ai_companies: { run: 'gemini' as const, check: 'claude' as const } };
    expect(() => assertDraftCompany(test, 'gemini')).not.toThrow();
    expect(() => assertDraftCompany(test, 'claude')).toThrow(/kept only gemini/);
    expect(() => assertDraftCompany({ parts: [], agenda: [] }, 'claude')).not.toThrow();
  });

  it('picks the camp\'s own nodes with embeddings made on this machine', async () => {
    const taxonomy = {
      safetyist: { nodes: [node('saf-beliefs-001', 'Oversight')] },
      accelerationist: { nodes: [node('acc-beliefs-001', 'Speed')] },
      situations: { nodes: [] },
      policyRegistry: [{ id: 'pol-001', action: 'Old', status: 'merged' }],
      embeddings: {},
    } as unknown as TopicTaxonomy;
    const ctx = await localNodeSelection(BUILTIN_AI_CONTEXT, taxonomy, soulFor)('safetyist', 'a part');
    expect(ctx.povNodes.map(n => n.id)).toEqual(['saf-beliefs-001']);
    expect(ctx.policyRegistry).toEqual([]);
  });
});
