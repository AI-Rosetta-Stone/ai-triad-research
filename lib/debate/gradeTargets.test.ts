// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2193 (PI request, CL review): default audience general_public; grade targets one lower; synthesis one grade below the statement
// target; the preamble text derives from the table, not a second copy. The numbers are STIPULATED (no evidence behind them).
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { describe, it, expect } from 'vitest';
import {
  AUDIENCE_GRADE_TARGET, DEFAULT_AUDIENCE, SYNTHESIS_GRADE_OFFSET, getReadingLevel, getSynthesisReadingLevel, gradeTargetFor, gradeTargetPreamble,
} from './prompts/shared-helpers.js';
import { contextCompressionPrompt } from './prompts/synthesis.js';
import type { DebateAudience } from './types.js';
import { runReadabilityEditPass } from './turnPipeline/readabilityEditPass.js';

const AUDIENCES = Object.keys(AUDIENCE_GRADE_TARGET) as DebateAudience[];
const line = (t: number, c: number) => `target Flesch-Kincaid grade ~${t}, no higher than ${c},`;

describe('the grade table', () => {
  it('policymakers 11/12; every other audience 9/10', () => {
    expect(AUDIENCE_GRADE_TARGET.policymakers).toEqual({ target: 11, ceiling: 12 });
    for (const a of AUDIENCES.filter(x => x !== 'policymakers')) expect(AUDIENCE_GRADE_TARGET[a]).toEqual({ target: 9, ceiling: 10 });
  });
  it('the default audience is general_public', () => {
    expect(DEFAULT_AUDIENCE).toBe('general_public');
    expect(gradeTargetFor(undefined)).toEqual({ target: 9, ceiling: 10 });
    expect(gradeTargetPreamble(undefined)).toBe(gradeTargetPreamble('general_public'));
    expect(getReadingLevel(undefined)).toBe(getReadingLevel('general_public'));
  });
});

describe('the preamble text derives from the table', () => {
  it.each(AUDIENCES)('%s: the text carries the table numbers', a => {
    const { target, ceiling } = AUDIENCE_GRADE_TARGET[a];
    expect(gradeTargetPreamble(a)).toContain(line(target, ceiling));
  });
  it('changing nothing but the offset changes only the numbers', () => {
    const base = gradeTargetPreamble('general_public');
    expect(gradeTargetPreamble('general_public', 1)).toBe(base.replace(line(9, 10), line(8, 9)));
  });
});

describe('synthesis reads one grade below the statement target', () => {
  it('the offset is 1', () => { expect(SYNTHESIS_GRADE_OFFSET).toBe(1); });
  it.each(AUDIENCES)('%s: target and ceiling both drop by one', a => {
    const { target, ceiling } = AUDIENCE_GRADE_TARGET[a];
    expect(gradeTargetFor(a, SYNTHESIS_GRADE_OFFSET)).toEqual({ target: target - 1, ceiling: ceiling - 1 });
    const level = getSynthesisReadingLevel(a);
    expect(level).toContain(line(target - 1, ceiling - 1));
    expect(level).not.toContain(line(target, ceiling));
  });
  it('general_public synthesis is 8/9 and policymakers synthesis is 10/11', () => {
    expect(getSynthesisReadingLevel('general_public')).toContain(line(8, 9));
    expect(getSynthesisReadingLevel('policymakers')).toContain(line(10, 11));
  });
  it('with no audience set, synthesis is the general_public 8/9', () => {
    expect(getSynthesisReadingLevel(undefined)).toBe(getSynthesisReadingLevel('general_public'));
  });
  it('the statement reading level is unchanged by the synthesis variant (offset defaults to 0)', () => {
    expect(getReadingLevel('policymakers')).toContain(line(11, 12));
    expect(getReadingLevel('policymakers', 0)).toBe(getReadingLevel('policymakers'));
  });
  it('a synthesis prompt carries the synthesis numbers, not the statement ones', () => {
    const p = contextCompressionPrompt(BUILTIN_AI_CONTEXT, 'A short transcript.', 'general_public');
    expect(p).toContain(line(8, 9));
    expect(p).not.toContain(line(9, 10));
    expect(contextCompressionPrompt(BUILTIN_AI_CONTEXT, 'A short transcript.')).toContain(line(8, 9));
    expect(contextCompressionPrompt(BUILTIN_AI_CONTEXT, 'A short transcript.', 'policymakers')).toContain(line(10, 11));
  });
});

// Quality #7273 (p/132#345): the readability edit pass with no audience uses the DEFAULT audience's target, not the old policymakers one.
describe('the readability edit pass default audience', () => {
  const LONG = 'This is a sentence that keeps going and going well past the thirty word limit because it never stops to take a breath and keeps adding more clauses until it is far too long for anyone to read comfortably.';
  const promptFor = async (audience: DebateAudience | undefined) => {
    let seen = '';
    await runReadabilityEditPass(LONG, audience, async (p: string) => { seen = p; return '{}'; }, 'm', 'x');
    return seen;
  };
  it('no audience reads the general_public target 9/10', async () => {
    const p = await promptFor(undefined);
    expect(p).toContain('grade ~9 (ceiling 10)');
    expect(p).not.toContain('grade ~11 (ceiling 12)');
    expect(p).toBe(await promptFor('general_public'));
  });
  it('policymakers still read 11/12', async () => {
    expect(await promptFor('policymakers')).toContain('grade ~11 (ceiling 12)');
  });
});
