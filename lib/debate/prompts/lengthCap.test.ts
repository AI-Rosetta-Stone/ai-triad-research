// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3498, t/3503: plan and draft prompts cap a statement at 350 words for every audience; own-form moves do not.

import { describe, it, expect } from 'vitest';
import { capsLength, statementParagraphs, STATEMENT_PARAGRAPHS } from './shared-instructions.js';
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
    expect(text(build())).toContain('the statement will be at most 350 words');
  });

  it.each([
    ['opening draft', () => draftOpeningStagePrompt(opening, '{}', '{}')],
    ['later-turn draft', () => draftStagePrompt(turn, '{}', '{}')],
    ['command-line draft', () => draftStageEnvelope(turn, '{}', '{}')],
  ])('%s carries the length rule', (_name, build) => {
    const draft = text(build());
    expect(draft).toContain('LENGTH: at most 350 words, in 3 paragraphs');
    expect(draft).not.toContain('3 to 5 paragraphs');
  });
});

describe('a move that sets its own form', () => {
  const compress = { move: 'COMPRESS', isTargeted: true, directResponsePattern: 'Say it in three sentences.' };
  const challenge = { move: 'CHALLENGE', isTargeted: true, directResponsePattern: 'Answer the objection.' };

  it('keeps it; other directed turns are capped', () => {
    expect(statementParagraphs(compress as never)).toBe(STATEMENT_PARAGRAPHS);
    expect(capsLength(challenge as never)).toBe(true);
    expect(capsLength({ ...compress, isTargeted: false } as never)).toBe(true);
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
