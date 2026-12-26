// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3498: general-audience plan and draft prompts cap a statement at 350 words; other audiences and own-form moves do not.

import { describe, it, expect } from 'vitest';
import { capsLength, statementParagraphs, STATEMENT_PARAGRAPHS } from './shared-instructions.js';
import { planStageEnvelope, draftStageEnvelope } from '../envelopes.js';
import { stageInput } from '../promptParity/scenario.js';

describe('the general-audience length cap', () => {
  it('applies to the general audience, which is the default', () => {
    expect(capsLength(undefined)).toBe(true);
    expect(capsLength('general_public')).toBe(true);
    const rules = statementParagraphs('general_public');
    expect(rules).toContain('LENGTH: at most 350 words, in 3 paragraphs');
    expect(rules).not.toContain('3 to 5 paragraphs');
  });

  it('leaves every other audience with the paragraph rules it had', () => {
    for (const audience of ['policymakers', 'technical_researchers', 'industry_leaders', 'academic_community'] as const) {
      expect(statementParagraphs(audience)).toBe(STATEMENT_PARAGRAPHS);
    }
  });

  it('leaves a move that sets its own form alone, and caps the other directed turns', () => {
    const compress = { move: 'COMPRESS', isTargeted: true, directResponsePattern: 'Say it in three sentences.' };
    const challenge = { move: 'CHALLENGE', isTargeted: true, directResponsePattern: 'Answer the objection.' };
    expect(statementParagraphs('general_public', compress as never)).toBe(STATEMENT_PARAGRAPHS);
    expect(capsLength('general_public', challenge as never)).toBe(true);
    expect(capsLength('general_public', { ...compress, isTargeted: false } as never)).toBe(true);
  });
});

describe('a command-line later turn (envelopes.ts)', () => {
  const prompts = (audience: Parameters<typeof stageInput>[1]) => {
    const input = stageInput('safetyist', audience);
    return [planStageEnvelope(input, '{}'), draftStageEnvelope(input, '{}', '{}')].map(p => JSON.stringify(p));
  };

  it('carries the length rule for the general audience', () => {
    const [plan, draft] = prompts({ audience: 'general_public' });
    expect(plan).toContain('the statement will be at most 350 words');
    expect(draft).toContain('LENGTH: at most 350 words, in 3 paragraphs');
    expect(draft).not.toContain('3 to 5 paragraphs');
  });

  it('carries no length rule for another audience', () => {
    const [plan, draft] = prompts({ audience: 'policymakers' });
    expect(plan).not.toContain('350 words');
    expect(plan).toContain('Which 1-5 dialectical moves');
    expect(draft).not.toContain('350 words');
    expect(draft).toContain('3 to 5 paragraphs');
  });
});
