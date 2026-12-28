// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PovNode } from '../taxonomyTypes.js';
import { parseReviewArgs, refusedCall } from '../reflectionReviewCli.js';
import { runReview, type ReviewDeps, type ReviewRequest } from './run.js';
import { decisionsFileName, type ReviewedItem, type ReviewRunFile } from './types.js';

const OLD = 'A Desire within x discourse that things are tested.\nEncompasses: alpha, beta.\nExcludes: z.';
const NEW = 'A Desire within x discourse that things are tested.\nEncompasses: alpha, gamma.\nExcludes: z.';

const idea = (id: string): PovNode => ({
  id, category: 'Desires', label: 'L', description: NEW,
  description_history: [
    { date: '2026-01-01', value: OLD, source: 'initial' },
    { date: '2026-02-01', previous: OLD, value: NEW, source: 'debate_reflection', debate_id: 'd1', reason: 'because' },
  ],
} as unknown as PovNode);

const reply = (over: Record<string, unknown> = {}) => JSON.stringify({
  steps: [{ wording: 2, did: 'replaced', reason_earns_it: 'no', problem: 'It swapped one entry for another.' }],
  proposal: 'new_text', label: 'L', description: OLD,
  restored: [{ entry: 'beta', from_wording: 1 }], added_new: [], new_items: [],
  answers: [{ problem: 'p', how_the_proposal_deals_with_it: 'h' }], summary: 'It puts beta back.', confidence: 'high', what_i_could_not_tell: null,
  ...over,
});

let root: string;
let prompts: string[];
let replies: string[];

const deps = (): ReviewDeps => ({
  generate: async prompt => {
    prompts.push(prompt);
    return { text: replies.shift() ?? reply(), usage: { inputTokens: 1000, outputTokens: 1000 } };
  },
  cost: (_model, u) => (u.inputTokens + u.outputTokens) / 100_000,
  embed: async texts => {
    const seen = [...new Set(texts)];
    return texts.map(t => seen.map(s => (s === t ? 1 : 0)));
  },
  refused: refusedCall,
  now: () => new Date('2026-12-27T12:00:00Z'),
  log: () => {},
});

const request = (over: Partial<ReviewRequest> = {}): ReviewRequest => ({
  dataRoot: root, camps: [{ pov: 'safetyist', nodes: [idea('i-1'), idea('i-2')] }], debateTitle: () => 'Schools',
  runId: 'r1', model: 'm', costCapUsd: 5, ids: null, redo: [], dryRun: false, ...over,
});

const reviewFile = () => path.join(root, 'taxonomy', 'proposals', 'reflection-review', 'r1.json');
const readRun = () => JSON.parse(fs.readFileSync(reviewFile(), 'utf-8')) as ReviewRunFile;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-'));
  prompts = [];
  replies = [];
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('runReview', () => {
  it('writes each idea with the measured step, the judgement and the proposal', async () => {
    const result = await runReview(request(), deps());
    const item = readRun().items[0] as ReviewedItem;

    expect(result.done).toEqual(['i-1', 'i-2']);
    expect(item.summary).toBe('It puts beta back.');
    expect(item.steps[1]).toMatchObject({ direction: 'replaced', lost: ['beta'], added: ['gamma'], reason_earns_it: 'no', debate_title: 'Schools' });
    expect(item.proposal).toEqual({ kind: 'new_text', label: 'L', description: OLD });
    expect(item.checks).toEqual([]);
    expect(prompts[0]).toContain('measured by word similarity: lost [beta]; added [gamma]');
    expect(readRun()).toMatchObject({ calls: 2, cost_usd: 0.04, model: 'm' });
  });

  it('calls and writes nothing on a dry run', async () => {
    const result = await runReview(request({ dryRun: true }), deps());
    expect(result.planned).toEqual(['i-1', 'i-2']);
    expect(result.estimatedUsd).toBeGreaterThan(0);
    expect(prompts).toEqual([]);
    expect(fs.existsSync(path.join(root, 'taxonomy'))).toBe(false);
  });

  it('writes nothing but the review file', async () => {
    const camps = [{ pov: 'safetyist', nodes: [idea('i-1')] }];
    const before = JSON.stringify(camps);
    await runReview(request({ camps }), deps());
    expect(JSON.stringify(camps)).toBe(before);
    expect(fs.readdirSync(path.dirname(reviewFile()))).toEqual(['r1.json']);
  });

  it('stops before a call that could pass the cap, and resumes where it stopped', async () => {
    // The worst case of a call is about $0.18 here: one call fits under 0.19, a second does not.
    const first = await runReview(request({ costCapUsd: 0.19 }), deps());
    expect(first).toMatchObject({ done: ['i-1'], notRun: ['i-2'] });
    const second = await runReview(request(), deps());
    expect(second).toMatchObject({ planned: ['i-2'], done: ['i-2'] });
    expect(readRun().items.map(i => i.node_id)).toEqual(['i-1', 'i-2']);
  });

  it('asks once more for an unreadable reply, then records the idea as failed and tries it again next run', async () => {
    replies = ['not json', reply({ summary: '' })];
    const result = await runReview(request({ ids: ['i-1'] }), deps());
    expect(result.failed).toEqual(['i-1']);
    expect(prompts).toHaveLength(2);
    expect(readRun().items[0]).toMatchObject({ status: 'failed' });

    expect((await runReview(request({ ids: ['i-1'] }), deps())).done).toEqual(['i-1']);
  });

  it('marks an entry that is in no earlier wording, and a restored entry that is not where it says', async () => {
    replies = [reply({ description: OLD.replace('beta', 'delta'), restored: [{ entry: 'beta', from_wording: 2 }] })];
    await runReview(request({ ids: ['i-1'] }), deps());
    const checks = (readRun().items[0] as ReviewedItem).checks;
    expect(checks.map(c => c.check)).toEqual(['restored_entry_not_in_wording', 'entry_in_no_earlier_wording']);
    expect(checks[1].detail).toContain('did not list it');
  });

  it('warns about what it leaves out of an answer', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    replies = [reply({ new_items: [{ label: 'no text' }], confidence: 'sure' })];
    await runReview(request({ ids: ['i-1'] }), deps());

    expect(readRun().items[0]).toMatchObject({ new_ideas: [], confidence: 'low' });
    expect(warned.mock.calls.map(c => String(c[0])).join('\n')).toMatch(/left out entries without label and description[\s\S]*confidence/);
    warned.mockRestore();
  });

  it('marks a proposal out of form and a new idea that copies one the camp has', async () => {
    replies = [reply({ proposal: 'new_text', description: 'just a sentence', restored: [], new_items: [{ label: 'L', description: NEW }] })];
    await runReview(request({ ids: ['i-1'] }), deps());
    expect((readRun().items[0] as ReviewedItem).checks.map(c => c.check)).toEqual(['three_line_form', 'new_idea_near_copy']);
  });

  it('shows a similarity match with different words as a pair to judge, not as unchanged', async () => {
    const near = { ...deps(), embed: async (texts: string[]) => texts.map(t => (/beta|gamma/.test(t) ? [1, 0] : [0, 1])) };
    await runReview(request({ ids: ['i-1'] }), near);

    expect(prompts[0]).toContain('measured by word similarity: reworded or swapped: "beta" -> "gamma"\n');
    const [, step] = (readRun().items[0] as ReviewedItem).steps;
    expect(step).toMatchObject({ lost: [], added: [], reworded: [{ from: 'beta', to: 'gamma' }] });
  });

  it('accepts a proposal with more than five entries', async () => {
    replies = [reply({ description: OLD.replace('alpha, beta', 'alpha, beta, gamma, delta, epsilon, zeta, eta') })];
    await runReview(request({ ids: ['i-1'] }), deps());
    expect((readRun().items[0] as ReviewedItem).checks.map(c => c.check)).not.toContain('three_line_form');
  });

  it('has the spend on disk when a check fails after a paid call', async () => {
    let calls = 0;
    const failing = deps();
    const embed = failing.embed;
    failing.embed = async texts => {
      if (prompts.length > 0) { calls++; throw new Error('embedder down'); }
      return embed(texts);
    };

    await expect(runReview(request({ ids: ['i-1'] }), failing)).rejects.toThrow(/embedder down/);
    expect(calls).toBe(1);
    expect(readRun()).toMatchObject({ calls: 1, cost_usd: 0.02, items: [] });
  });

  it('keeps the earlier proposal when a redo fails', async () => {
    await runReview(request({ ids: ['i-1'] }), deps());
    replies = ['not json', 'not json'];
    const result = await runReview(request({ ids: [], redo: ['i-1'] }), deps());

    expect(result.failed).toEqual(['i-1']);
    expect(readRun().items).toEqual([expect.objectContaining({ node_id: 'i-1', status: 'done' })]);
    expect(readRun().calls).toBe(3);
  });

  it.each([
    'Claude API error 400: You have reached your specified API usage limits.',
    'Claude 429: rate limited',
    'Gemini API error 401: bad key',
  ])('stops at once, at no cost, when the call is refused: %s', async message => {
    const refusing = { ...deps(), generate: vi.fn(async () => { throw new Error(message); }) };

    await expect(runReview(request(), refusing)).rejects.toThrow(/the call was refused/);
    expect(refusing.generate).toHaveBeenCalledTimes(1);
    expect(readRun()).toMatchObject({ calls: 1, cost_usd: 0, items: [] });
  });

  it.each(['fetch failed: connect ETIMEDOUT 1.2.3.4:443', 'AI call timed out after 420s', 'Claude API error 529: overloaded'])(
    'counts the most a call could cost when it may have been billed: %s', async message => {
      const failing = { ...deps(), generate: vi.fn(async () => { throw new Error(message); }) };
      const result = await runReview(request({ ids: ['i-1'] }), failing);

      expect(result.failed).toEqual(['i-1']);
      expect(failing.generate).toHaveBeenCalledTimes(2);
      expect(readRun().cost_usd).toBeGreaterThan(0.3);
    });

  it('fails only the one idea, at no cost, when its own prompt is refused', async () => {
    let first = true;
    const refusing = { ...deps(), generate: vi.fn(async (prompt: string) => {
      if (prompt.includes('ITEM i-1 ')) throw new Error('Claude API error 400: prompt is too long');
      first = false;
      return { text: reply(), usage: { inputTokens: 1000, outputTokens: 1000 } };
    }) };
    const result = await runReview(request(), refusing);

    expect(first).toBe(false);
    expect(result).toMatchObject({ failed: ['i-1'], done: ['i-2'] });
    expect(readRun().cost_usd).toBe(0.02);
  });

  it('leaves out an idea another has replaced, named or not', async () => {
    const camps = [{ pov: 'safetyist', nodes: [idea('i-1'), { ...idea('i-2'), superseded_by: 'i-1' }] }];
    expect((await runReview(request({ camps, dryRun: true }), deps())).planned).toEqual(['i-1']);
    expect((await runReview(request({ camps, ids: ['i-2'], dryRun: true }), deps())).planned).toEqual([]);
  });

  it("saves what the model says a rewrite did, and only the four values", async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    replies = [reply(), reply({ steps: [{ wording: 2, did: 'narrowed', reason_earns_it: 'no', problem: null }] })];
    await runReview(request(), deps());
    const [first, second] = readRun().items as ReviewedItem[];

    expect(first.steps[1]).toMatchObject({ did: 'replaced', direction: 'replaced' });
    expect(first.steps[0]).not.toHaveProperty('did');
    expect(second.steps[1]).not.toHaveProperty('did');
    expect(warned.mock.calls.map(c => String(c[0])).join('\n')).toContain('narrowed');
    warned.mockRestore();
  });

  it('refuses to redo an idea with a decision, and leaves the decisions file alone', async () => {
    await runReview(request(), deps());
    const decisions = path.join(path.dirname(reviewFile()), decisionsFileName('r1'));
    const text = JSON.stringify({ format_version: 1, run_id: 'r1', decisions: { 'i-1': { state: 'accepted', at: '', edited_by_person: false } } });
    fs.writeFileSync(decisions, text);

    await expect(runReview(request({ ids: [], redo: ['i-1'] }), deps())).rejects.toThrow(/already has a decision/);
    expect((await runReview(request({ ids: [], redo: ['i-2'] }), deps())).done).toEqual(['i-2']);
    expect(fs.readFileSync(decisions, 'utf-8')).toBe(text);
  });

  it('refuses a model with no price before calling it', async () => {
    const unpriced = { ...deps(), cost: vi.fn(() => undefined) };
    await expect(runReview(request(), unpriced)).rejects.toThrow(/no price/);
    expect(prompts).toEqual([]);
  });

  it('will not continue a run with another model', async () => {
    await runReview(request(), deps());
    await expect(runReview(request({ model: 'other' }), deps())).rejects.toThrow(/was made with model/);
  });
});

describe('parseReviewArgs', () => {
  const now = new Date('2026-12-27T15:30:00Z');

  it('needs a model and a cap, with no default for either', () => {
    expect(() => parseReviewArgs(['--cost-cap', '5'], now)).toThrow(/--model is required/);
    expect(() => parseReviewArgs(['--model', 'm'], now)).toThrow(/--cost-cap is required/);
    expect(() => parseReviewArgs(['--model', 'm', '--cost-cap'], now)).toThrow(/has no value/);
    expect(() => parseReviewArgs(['--model', 'm', '--cost-cap', '5', '--nope'], now)).toThrow(/unknown argument/);
  });

  it('reviews every rewritten idea unless told which', () => {
    expect(parseReviewArgs(['--model', 'm', '--cost-cap', '5'], now)).toMatchObject({ ids: null, dryRun: false, runId: 'review-20261227T1530' });
    expect(parseReviewArgs(['--model', 'm', '--cost-cap', '5', '--ids', 'a, b', '--dry-run'], now)).toMatchObject({ ids: ['a', 'b'], dryRun: true });
    expect(parseReviewArgs(['--model', 'm', '--cost-cap', '5', '--run-id', 'r', '--redo', 'a'], now)).toMatchObject({ ids: [], redo: ['a'] });
    expect(() => parseReviewArgs(['--model', 'm', '--cost-cap', '5', '--redo', 'a'], now)).toThrow(/needs the --run-id/);
  });
});
