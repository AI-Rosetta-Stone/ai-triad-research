// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3498, t/3503, t/3764: plan and draft prompts limit a statement to 320 words for every audience, own-form moves included.

import { describe, it, expect } from 'vitest';
import { keepsOwnForm, statementParagraphs, STATEMENT_PARAGRAPHS } from './shared-instructions.js';
import { planStagePrompt, draftStagePrompt } from './turn-pipeline.js';
import { planOpeningStagePrompt, draftOpeningStagePrompt } from './opening.js';
import { planStageEnvelope, draftStageEnvelope } from '../envelopes.js';
import { stageInput, openingInput } from '../promptParity/scenario.js';
import { buildRepairBlock } from '../turnPipeline/microFix.js';
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';

const AUDIENCES = ['general_public', 'policymakers', 'technical_researchers', 'industry_leaders', 'academic_community'] as const;
const text = (p: unknown) => JSON.stringify(p);

describe.each(AUDIENCES)('the length cap for %s', audience => {
  const turn = stageInput('safetyist', { audience });
  const opening = openingInput('safetyist', { audience });

  it.each([
    ['opening plan', () => planOpeningStagePrompt(opening, '{}')],
    ['later-turn plan', () => planStagePrompt(turn, '{}')],
    ['command-line plan', () => planStageEnvelope(turn, '{}')],
  ])('%s plans one main point', (_name, build) => {
    expect(text(build())).toContain('the statement will be at most 320 words');
  });

  it.each([
    ['opening draft', () => draftOpeningStagePrompt(opening, '{}', '{}')],
    ['later-turn draft', () => draftStagePrompt(turn, '{}', '{}')],
    ['command-line draft', () => draftStageEnvelope(turn, '{}', '{}')],
  ])('%s carries the length rule', (_name, build) => {
    const draft = text(build());
    expect(draft).toContain('LENGTH: at most 320 words, in 3 paragraphs');
    expect(draft).not.toContain('3 to 5 paragraphs');
  });
});

describe('a move that sets its own form (t/3764)', () => {
  const commit = { move: 'COMMIT', isTargeted: true, directResponsePattern: 'State three things.' };
  const challenge = { move: 'CHALLENGE', isTargeted: true, directResponsePattern: 'Answer the objection.' };
  const own = { ...stageInput('safetyist', { audience: 'general_public' }), pendingIntervention: commit };

  it('is told from the moves that only shape paragraph 1', () => {
    expect(keepsOwnForm(commit as never)).toBe(true);
    expect(keepsOwnForm(challenge as never)).toBe(false);
    expect(keepsOwnForm({ ...commit, isTargeted: false } as never)).toBe(false);
  });

  it('gets the word limit without the 3-paragraph shape', () => {
    const rules = statementParagraphs(commit as never);
    expect(rules).toContain('at most 320 words for the whole statement, the required first paragraph included');
    expect(rules).toContain(STATEMENT_PARAGRAPHS);
    expect(rules).not.toContain('in 3 paragraphs');
  });

  it.each([
    ['later-turn draft', () => draftStagePrompt(own as never, '{}', '{}')],
    ['command-line draft', () => draftStageEnvelope(own as never, '{}', '{}')],
    ['later-turn plan', () => planStagePrompt(own as never, '{}')],
    ['command-line plan', () => planStageEnvelope(own as never, '{}')],
  ])('%s carries it', (_name, build) => {
    const prompt = text(build());
    expect(prompt).toContain('at most 320 words');
    expect(prompt).toContain('the required first paragraph included');
    expect(prompt).not.toContain('plus ONE main point');
  });
});

// t/3502: the retry for a one-block draft leaves the count to the draft prompt, so it can't contradict the cap.
describe('the one-paragraph retry', () => {
  it('names no paragraph count of its own', () => {
    const block = buildRepairBlock(['Statement is a single paragraph; split into paragraphs'], BUILTIN_AI_CONTEXT);
    expect(block).toContain("as many as your task's paragraph rules ask for");
    expect(block).not.toMatch(/\d\s*(-|to)\s*\d+ (separate )?paragraphs/);
  });
});
