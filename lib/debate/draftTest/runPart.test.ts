// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runPart, type RunPartDeps } from './runPart.js';
import { splitDraft } from './parts.js';
import { draftTurnPrompt, draftSoulBlock, type SoulValues } from '../prompts/draftTest.js';
import { NO_ANECDOTE_RULE, PROMPT_WORD_LIMIT, MUST_CORE_BEHAVIORS } from '../prompts/shared-instructions.js';
import type { SpeakerId } from '../types/phase.js';
import type { TranscriptEntry } from '../types/session.js';
import type { DraftTest } from './types.js';

const DRAFT = 'A caseworker reviews every refusal.\n\nThe vendor keeps records.';
const CAMPS: SpeakerId[] = ['accelerationist', 'safetyist', 'skeptic'];
const QUOTE = 'reviews every refusal';
const SOUL: SoulValues = { value_hierarchy: ['{first value}', '{second value}'], epistemic_stance: ['{entry}'], boundaries: { hardcoded: ['{hardcoded boundary}'], softcoded: ['{softcoded boundary}'] } };

const none = JSON.stringify({ position: 'none', problems: [], fixes: [], notes: [], taxonomy_ids: [] });
const object = JSON.stringify({ position: 'objection', problems: [{ quote: QUOTE, what_goes_wrong: 'Review becomes a signature.', critic: 'auditors' }], fixes: [{ problem: 'N1', change: 'Require a written reason.', cost: 'Time.' }], notes: [], taxonomy_ids: ['saf-beliefs-001'] });
const agree = (...fix: string[]): string => JSON.stringify({ verdicts: fix.map(f => ({ fix: f, answer: 'accept' })), new_problems: [], new_fixes: [], taxonomy_ids: [] });

function setup(answer: (camp: SpeakerId, call: number) => string, signal?: AbortSignal): { deps: RunPartDeps; prompts: string[]; saved: DraftTest[] } {
  const prompts: string[] = [];
  const saved: DraftTest[] = [];
  let ids = 0;
  const deps: RunPartDeps = {
    camps: CAMPS.map(id => ({ id, viewpoint: `You argue as ${id}.`, soul: SOUL })),
    ask: async (prompt, camp) => { prompts.push(prompt); return answer(camp, prompts.length); },
    grounding: async () => '[saf-beliefs-001] Oversight decays.',
    matchAgainst: 'part',
    knownTaxonomyId: id => id === 'saf-beliefs-001',
    newId: () => `e${++ids}`,
    now: () => '2026-12-30T00:00:00Z',
    save: async test => { saved.push(test); },
    signal,
  };
  return { deps, prompts, saved };
}

const test_ = (): DraftTest => ({ parts: splitDraft(DRAFT), agenda: ['P1', 'P2'] });

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('runPart', () => {
  it('ends after one round when every camp passes', async () => {
    const { deps, prompts } = setup(() => none);
    const { test, added } = await runPart(test_(), 'P1', [], deps);
    expect(prompts).toHaveLength(3);
    expect(test.parts[0]).toMatchObject({ state: 'done', entry_ids: ['e1', 'e2', 'e3'], debated_text: test.parts[0].text });
    expect(added.every(e => e.content === 'No objection to this part.')).toBe(true);
    expect(test.parts[1].state).toBe('not_started');
  });

  it('matches the nodes against the part or the draft, and saves which', async () => {
    for (const matchAgainst of ['part', 'draft'] as const) {
      const seen: string[] = [];
      const { deps } = setup(() => none);
      deps.matchAgainst = matchAgainst;
      deps.grounding = async (_camp, text) => { seen.push(text); return ''; };
      const { added } = await runPart(test_(), 'P2', [], deps);
      expect(seen[0]).toBe(matchAgainst === 'part' ? 'The vendor keeps records.' : DRAFT);
      expect(added[0].metadata).toMatchObject({ draft: { matched: matchAgainst } });
    }
  });

  it('shows every camp in a round the same list, and ends when a round adds nothing', async () => {
    const { deps, prompts } = setup((camp, call) => (call <= 3 ? (camp === 'safetyist' ? object : none) : camp === 'safetyist' ? agree() : agree('F1')));
    const { added } = await runPart(test_(), 'P1', [], deps);
    expect(prompts).toHaveLength(6);
    const lists = prompts.slice(3).map(p => p.split('=== THE LIST SO FAR ===')[1].split('=== END')[0]);
    expect(new Set(lists).size).toBe(1);
    expect(lists[0]).toContain('X1. On "reviews every refusal": Review becomes a signature. (raised by safetyist)');
    expect(lists[0]).toContain('F1. Change: Require a written reason.');
    expect(added[3].content).toBe('Accept: Require a written reason.');
    expect(added[1].taxonomy_refs).toEqual([{ node_id: 'saf-beliefs-001', relevance: '' }]);
  });

  it('retries once, saves a failed reply as failed, and does not let it end the part', async () => {
    const { deps, prompts } = setup((camp, call) => (camp === 'skeptic' && call <= 4 ? 'not json' : call <= 4 ? none : agree()));
    const { added } = await runPart(test_(), 'P1', [], deps);
    expect(added[2]).toMatchObject({ type: 'system', metadata: { draft: { camp: 'skeptic', round: 1, failed: 'not a JSON object' } } });
    expect(prompts.length).toBe(4 + 3);   // round 1 with a retry, then round 2 although nobody objected
  });

  it('stops between replies and continues with only the camps that have not answered', async () => {
    const control = new AbortController();
    const first = setup((_camp, call) => { if (call === 2) control.abort(); return none; }, control.signal);
    const stopped = await runPart(test_(), 'P1', [], first.deps);
    expect(stopped.test.parts[0]).toMatchObject({ state: 'stopped', entry_ids: ['e1', 'e2'] });

    const second = setup(() => none);
    second.deps.newId = () => 'e3';
    const done = await runPart(stopped.test, 'P1', stopped.added, second.deps);
    expect(second.prompts).toHaveLength(1);
    expect(second.prompts[0]).toContain('You argue as skeptic.');
    expect(done.test.parts[0]).toMatchObject({ state: 'done', entry_ids: ['e1', 'e2', 'e3'] });
  });

  it('runs a fixed part for at most two rounds, with replies and no changes', async () => {
    const fixedObject = JSON.stringify({ position: 'objection', problems: [{ quote: QUOTE, what_goes_wrong: 'Too slow.', reply: 'Staff are being hired.', unanswered: 'The backlog.' }], taxonomy_ids: [] });
    const { deps, prompts } = setup((_camp, call) => {
      if (call <= 3) return fixedObject;
      return JSON.stringify({ verdicts: [{ problem: 'X1', answer: 'does_not', leaves_open: 'Cost.' }], new_problems: [{ quote: 'every refusal', what_goes_wrong: `Another ${call}.` }], taxonomy_ids: [] });
    });
    const test = test_();
    test.parts[0].fixed = true;
    await runPart(test, 'P1', [], deps);
    expect(prompts).toHaveLength(6);
    expect(prompts[4]).toContain('Reply: Staff are being hired.');
    expect(prompts[0]).not.toContain('"fixes"');
  });

  it('carries nothing the author typed into a prompt', async () => {
    const test = test_();
    test.parts[0].state = 'done';
    test.parts[0].problems = [{ id: 'X1', title: 't', quote: 'q', what: 'Seen before.', raised_by: [], entry_ids: [], fixes: [], answer: { kind: 'kept', reply: 'ZZREPLY', text: 'ZZTEXT' }, priority: 'ZZPRIORITY', owner: 'ZZOWNER' }];
    const { deps, prompts } = setup(() => none);
    await runPart(test, 'P2', [], deps);
    expect(prompts[0]).toContain('Seen before.');
    expect(prompts.join('')).not.toContain('ZZ');
  });
});

describe('draftTurnPrompt', () => {
  it('carries the approved blocks word for word, and one length limit', () => {
    const page = readFileSync(path.join(__dirname, 'approvedWording.md'), 'utf8').replace(/\r\n/g, '\n');
    const blocks = [...page.matchAll(/```\n([\s\S]*?)\n```/g)].map(m => m[1]);
    const kinds = ['first', 'firstFixed', 'later', 'laterFixed'] as const;
    expect(blocks).toHaveLength(kinds.length + 1);
    // The soul block: the page shows placeholders and an ellipsis where a list runs on.
    expect(draftSoulBlock(SOUL)).toBe(blocks[kinds.length].replace(/\n…/g, ''));
    kinds.forEach((kind, i) => {
      const prompt = draftTurnPrompt({ kind, partId: 'P2', viewpoint: 'v', soul: SOUL, draft: 'd', part: 'p', grounding: 'g', earlier: '' });
      expect(prompt).toContain(blocks[i].replaceAll('{part_number}', '2'));
      expect(prompt).not.toContain(`${PROMPT_WORD_LIMIT} words`);
    });
  });

  it('takes the shared rule from the debate prompts', () => {
    const prompt = draftTurnPrompt({ kind: 'first', partId: 'P2', viewpoint: 'v', soul: SOUL, draft: 'd', part: 'p', grounding: 'g', earlier: '' });
    expect(prompt).toContain(NO_ANECDOTE_RULE);
    expect(MUST_CORE_BEHAVIORS).toContain(NO_ANECDOTE_RULE);
    expect(prompt).toContain('part 2 of');
    expect(prompt).not.toContain('EARLIER PARTS');
  });
});
