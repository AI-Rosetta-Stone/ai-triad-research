// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1888 (spec docs/ux/debate-statement-readability.md section 3): every statement-writing prompt asks for blank-line paragraphs, and a statement
// over 150 words with no blank line logs a WARN (never a failure).
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  STATEMENT_PARAGRAPHS, openingStatementPrompt, debateResponsePrompt, crossRespondPrompt,
  draftOpeningStagePrompt, draftStagePrompt, draftFromSelectedClaimsPrompt,
} from './prompts.js';
import { POVER_INFO } from './types.js';
import { warnUnparagraphed, UNPARAGRAPHED_WARN_WORDS } from './turnPipeline/assemble.js';
import * as recorder from '../flight-recorder/index.js';

const D = { label: 'Sentinel', pov: 'safetyist', personality: 'careful' };
const TOPIC = 'Should frontier labs pause?';
const CTX = 'taxonomy context';
const stage = { label: D.label, pov: D.pov, soul: POVER_INFO['safetyist'], personality: D.personality, topic: TOPIC, taxonomyContext: CTX, recentTranscript: 'transcript', focusPoint: 'f', addressing: 'general' };

describe('STATEMENT_PARAGRAPHS', () => {
  it('carries the spec rules: 120-word threshold, 3 to 5 paragraphs, one blank line, no markdown structure, one idea, first sentence, order, same budget', () => {
    for (const phrase of ['longer than about 120 words', '3 to 5 paragraphs', 'one blank line', '\n\n', 'No headings, bullets, numbering, bold', 'One idea per paragraph',
      'at most about 5 sentences and 110 words', 'first sentence of each paragraph carries its point', 'respond to what was said', 'limits or exceptions',
      'length budget do not change', 'A shorter statement stays one paragraph']) {
      expect(STATEMENT_PARAGRAPHS).toContain(phrase);
    }
  });
});

describe('every statement-writing prompt includes the paragraph rules', () => {
  const builders: [string, () => string][] = [
    ['openingStatementPrompt', () => openingStatementPrompt(D.label, D.pov, D.personality, TOPIC, CTX, '', true, undefined, undefined, undefined, undefined, undefined, undefined, POVER_INFO['safetyist'])],
    ['debateResponsePrompt', () => debateResponsePrompt(D.label, D.pov, D.personality, TOPIC, CTX, 'transcript', 'What about safety?', 'Sentinel', undefined, undefined, undefined, undefined, undefined, POVER_INFO['safetyist'])],
    ['crossRespondPrompt', () => crossRespondPrompt(D.label, D.pov, D.personality, TOPIC, CTX, 'transcript', 'Focus on evidence.', 'Sentinel', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, POVER_INFO['safetyist'])],
    ['draftOpeningStagePrompt', () => draftOpeningStagePrompt({ ...stage, priorStatements: '', isFirst: true } as never, '{}', '{}')],
    ['draftStagePrompt', () => draftStagePrompt(stage as never, '{}', '{}')],
    ['draftFromSelectedClaimsPrompt', () => draftFromSelectedClaimsPrompt({ ...stage, selectedClaims: [{ text: 'c', classification: 'STRONG', dominant_component: 'x', reason: 'r' }], avoidClaims: [] } as never)],
  ];
  it.each(builders)('%s', (_name, build) => {
    const p = build();
    expect(p).toContain(STATEMENT_PARAGRAPHS);
    expect(p).not.toContain('A single unbroken block will be rejected'); // the old, contradictory rule is gone
  });
});

describe('warnUnparagraphed', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
  afterEach(() => { vi.restoreAllMocks(); });

  it('warns once for a statement over 150 words with no blank line, naming the word count', () => {
    const rec = vi.fn();
    vi.spyOn(recorder, 'getGlobalRecorder').mockReturnValue({ record: rec } as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(warnUnparagraphed(words(UNPARAGRAPHED_WARN_WORDS + 1), 'Sentinel')).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('151 words');
    expect(rec).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('no blank line') }));
  });
  it('does not warn at exactly 150 words, or when a blank line is present (also one with spaces on it)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(warnUnparagraphed(words(150))).toBe(false);
    expect(warnUnparagraphed(words(100) + '\n\n' + words(100))).toBe(false);
    expect(warnUnparagraphed(words(100) + '\n  \n' + words(100))).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });
  it('a single newline is not a blank line', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(warnUnparagraphed(words(100) + '\n' + words(100))).toBe(true);
  });
  it('never throws and returns false for an empty statement', () => {
    expect(warnUnparagraphed('')).toBe(false);
  });
});

describe('the assemblers call the check on the statement they store (t/1888)', () => {
  const longBlock = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
  const paragraphs = longBlock.slice(0, 600) + '\n\n' + longBlock.slice(600);
  afterEach(() => { vi.restoreAllMocks(); });

  function turnResult(statement: string) {
    return { plan: { planned_moves: [] }, cite: { taxonomy_refs: [], policy_refs: [] }, draft: { statement, claim_sketches: [] } } as never;
  }
  function openingResult(statement: string) {
    return { brief: {}, plan: { strategic_goal: 'g', core_thesis: 't' }, draft: { statement, claim_sketches: [] }, cite: { taxonomy_refs: [], policy_refs: [] }, stage_diagnostics: [], total_time_ms: 0 } as never;
  }

  it('assemblePipelineResult warns for a 200-word block, keeps the text as written, and is silent when paragraphs are there', async () => {
    const { assemblePipelineResult } = await import('./turnPipeline/assemble.js');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(assemblePipelineResult(turnResult(longBlock)).statement).toBe(longBlock);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(assemblePipelineResult(turnResult(paragraphs)).statement).toBe(paragraphs); // blank lines stored as written
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('assembleOpeningPipelineResult warns the same way', async () => {
    const { assembleOpeningPipelineResult } = await import('./turnPipeline/opening.js');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(assembleOpeningPipelineResult(openingResult(longBlock)).statement).toBe(longBlock);
    expect(warn).toHaveBeenCalledTimes(1);
    assembleOpeningPipelineResult(openingResult(paragraphs));
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
