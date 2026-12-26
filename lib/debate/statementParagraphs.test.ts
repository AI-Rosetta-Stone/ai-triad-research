// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1888 (spec docs/ux/debate-statement-readability.md section 3): every statement-writing prompt asks for blank-line paragraphs, and a statement
// over 150 words with no blank line logs a WARN (never a failure).
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  STATEMENT_PARAGRAPHS, openingStatementPrompt, debateResponsePrompt, crossRespondPrompt,
  draftOpeningStagePrompt, draftStagePrompt, draftFromSelectedClaimsPrompt,
} from './prompts.js';
import { statementParagraphs } from './prompts/shared-instructions.js';
import { POVER_INFO } from './types.js';
import { warnUnparagraphed, UNPARAGRAPHED_WARN_WORDS } from './turnPipeline/assemble.js';
import { runTurnPipeline } from './turnPipeline.js';
import * as recorder from '../flight-recorder/index.js';

const D = { label: 'Sentinel', pov: 'safetyist', personality: 'careful' };
const TOPIC = 'Should frontier labs pause?';
const CTX = 'taxonomy context';
const stage = { label: D.label, pov: D.pov, soul: POVER_INFO['safetyist'], camps: BUILTIN_AI_CONTEXT, personality: D.personality, topic: TOPIC, taxonomyContext: CTX, recentTranscript: 'transcript', focusPoint: 'f', addressing: 'general' };

describe('STATEMENT_PARAGRAPHS', () => {
  it('carries the spec rules: 120-word threshold, 3 to 5 paragraphs, one blank line, no markdown structure, one idea, first sentence, order, same budget', () => {
    for (const phrase of ['longer than about 120 words', '3 to 5 paragraphs', 'one blank line', '(inside the JSON string, \\n\\n)', 'No headings, bullets, numbering, bold', 'One idea per paragraph',
      'at most about 5 sentences and 110 words', 'first sentence of each paragraph carries its point', 'respond to what was said', 'limits or exceptions',
      'length budget do not change', 'A shorter statement stays one paragraph']) {
      expect(STATEMENT_PARAGRAPHS).toContain(phrase);
    }
  });
});

describe('every statement-writing prompt includes the paragraph rules', () => {
  const builders: [string, () => string][] = [
    ['openingStatementPrompt', () => openingStatementPrompt(D.label, D.pov, D.personality, TOPIC, CTX, '', true, undefined, undefined, undefined, undefined, undefined, undefined, POVER_INFO['safetyist'], { camps: BUILTIN_AI_CONTEXT })],
    ['debateResponsePrompt', () => debateResponsePrompt(D.label, D.pov, D.personality, TOPIC, CTX, 'transcript', 'What about safety?', 'Sentinel', undefined, undefined, undefined, undefined, undefined, POVER_INFO['safetyist'], { camps: BUILTIN_AI_CONTEXT })],
    ['crossRespondPrompt', () => crossRespondPrompt(D.label, D.pov, D.personality, TOPIC, CTX, 'transcript', 'Focus on evidence.', 'Sentinel', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, POVER_INFO['safetyist'], { camps: BUILTIN_AI_CONTEXT })],
    ['draftOpeningStagePrompt', () => draftOpeningStagePrompt({ ...stage, priorStatements: '', isFirst: true } as never, '{}', '{}')],
    ['draftStagePrompt', () => draftStagePrompt(stage as never, '{}', '{}')],
    ['draftFromSelectedClaimsPrompt', () => draftFromSelectedClaimsPrompt({ ...stage, selectedClaims: [{ text: 'c', classification: 'STRONG', dominant_component: 'x', reason: 'r' }], avoidClaims: [] } as never)],
  ];
  /** These two take the general audience's cap (t/3498), which is the default. */
  const capped = new Set(['draftOpeningStagePrompt', 'draftStagePrompt']);
  it.each(builders)('%s', (name, build) => {
    const p = build();
    expect(p).toContain(capped.has(name) ? statementParagraphs(undefined) : STATEMENT_PARAGRAPHS);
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

describe('the opening assembler calls the check on the statement it stores (t/1888)', () => {
  const longBlock = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
  const paragraphs = longBlock.slice(0, 600) + '\n\n' + longBlock.slice(600);
  afterEach(() => { vi.restoreAllMocks(); });

  function openingResult(statement: string) {
    return { brief: {}, plan: { strategic_goal: 'g', core_thesis: 't' }, draft: { statement, claim_sketches: [] }, cite: { taxonomy_refs: [], policy_refs: [] }, stage_diagnostics: [], total_time_ms: 0 } as never;
  }

  it('warns for a 200-word block, keeps the text as written, and is silent when paragraphs are there', async () => {
    const { assembleOpeningPipelineResult } = await import('./turnPipeline/opening.js');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(assembleOpeningPipelineResult(openingResult(longBlock)).statement).toBe(longBlock);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(assembleOpeningPipelineResult(openingResult(paragraphs)).statement).toBe(paragraphs);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('runTurnPipeline: the WARN looks at the model output before the auto-split, and the split uses the prompt threshold (t/1888)', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const sentence = (i: number) => `Claim ${i} says the policy cost 85 percent less in 2025 per the report.`;
  const block = (sentences: number) => Array.from({ length: sentences }, (_, i) => sentence(i)).join(' ');
  const words = (t: string) => t.split(/\s+/).length;
  const brief = { situation_assessment: 'The debate centers on governance.', key_claims_to_address: [], opponent_commitments: [] };
  const plan = { strategic_goal: 'Present evidence for proportionate regulation over blanket restrictions on development', planned_moves: [{ move: 'ASSERT', target: 'safetyist', detail: 'challenge' }], argument_sketch: 'Use specific examples from the EU AI Act implementation data to show that proportionate regulation works better than bans.', target_nodes: [] };

  async function run(statement: string) {
    const draft = { statement, claim_sketches: [{ claim: sentence(0), targets: [] }], move_types: [{ move: 'ASSERT', target: 'safetyist', detail: 't' }], disagreement_type: 'EMPIRICAL' };
    const responses: [string, string][] = [['micro-fix', '{}'], ['assumptions', '{}'], ['cite-retry', '{"taxonomy_refs":[],"policy_refs":[]}'], ['draft-quality', '{}'], ['brief', JSON.stringify(brief)], ['plan', JSON.stringify(plan)], ['draft', JSON.stringify(draft)], ['cite', '{"taxonomy_refs":[],"policy_refs":[]}']];
    const generate = vi.fn(async (_p: string, _m: string, _o: unknown, label: string) => responses.find(([k]) => label.includes(k))?.[1] ?? '{}');
    const input = { label: 'Accelerationist', pov: 'accelerationist', soul: POVER_INFO['accelerationist'], camps: BUILTIN_AI_CONTEXT, personality: 'Bold', topic: 'AI governance', taxonomyContext: '', commitmentContext: '', establishedPoints: '', edgeContext: '', concessionHint: '', recentTranscript: 'Safetyist: We need strict regulation.', focusPoint: 'regulation', addressing: 'Safetyist', phase: 'argumentation', priorMoves: ['REBUT'], turnsSinceLastConcession: 3, priorRefs: [], availablePovNodeIds: [], model: 'test-model', skipPreCheck: true };
    return runTurnPipeline(input as never, generate as never);
  }

  it('a 200-word single block WARNs (it is what the model wrote), and is then split by the safety net', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const text = block(15);
    expect(words(text)).toBeGreaterThan(150);
    const out = await run(text);
    expect(warn.mock.calls.filter(c => String(c[0]).includes('no blank line'))).toHaveLength(1);
    expect(out.draft.statement).toContain('\n\n');
  });

  it('a 100-word single paragraph (over 300 characters) is left as one paragraph and does not WARN', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const text = block(8);
    expect(words(text)).toBeLessThanOrEqual(120);
    expect(text.length).toBeGreaterThan(300);
    const out = await run(text);
    expect(out.draft.statement).toBe(text);
    expect(warn.mock.calls.filter(c => String(c[0]).includes('no blank line'))).toHaveLength(0);
  });
});

describe('no statement-writing prompt keeps the old always-3-to-5 rule (Quality p/132#291)', () => {
  const OLD = /3[-–]5 paragraphs|2[-–]4 paragraphs|MUST contain 3/i;
  const stage = { label: 'Sentinel', pov: 'safetyist', soul: POVER_INFO['safetyist'], camps: BUILTIN_AI_CONTEXT, personality: 'careful', topic: 'T', taxonomyContext: 'c', recentTranscript: 't', focusPoint: 'f', addressing: 'general' };

  it('allInstructions carries the reference to the PARAGRAPHS rules and not the old MUST', async () => {
    const { allInstructions } = await import('./prompts.js');
    for (const phase of [undefined, 'argumentation', 'concluding'] as const) {
      const text = allInstructions(BUILTIN_AI_CONTEXT, phase as never);
      expect(text).toContain('follows the PARAGRAPHS rules');
      expect(text).not.toContain('MUST contain 3');
    }
  });

  it('every audience detail instruction is free of a fixed paragraph count', async () => {
    const { getDetailInstruction } = await import('./prompts/shared-helpers.js');
    for (const audience of ['policymakers', 'technical_researchers', 'industry_leaders', 'academic_community', 'general_public'] as const) {
      expect(getDetailInstruction(audience)).not.toMatch(OLD);
    }
  });

  it('the only fixed count left in a built statement prompt is the conditional one in the shared rules (the exact set)', async () => {
    const { allInstructions } = await import('./prompts.js');
    const targeted = { isTargeted: true, targetDebater: 'Skeptic', moderator: 'x', question: 'q' } as never;
    const prompts = [
      openingStatementPrompt('A', 'safetyist', 'p', 'T', 'c', '', true, undefined, undefined, undefined, undefined, undefined, undefined, POVER_INFO['safetyist'], { camps: BUILTIN_AI_CONTEXT }),
      debateResponsePrompt('A', 'safetyist', 'p', 'T', 'c', 't', 'q', 'S', undefined, undefined, undefined, undefined, undefined, POVER_INFO['safetyist'], { camps: BUILTIN_AI_CONTEXT }),
      draftOpeningStagePrompt({ ...stage, priorStatements: '', isFirst: true } as never, '{}', '{}'),
      draftStagePrompt(stage as never, '{}', '{}'),
      draftStagePrompt({ ...stage, pendingIntervention: targeted } as never, '{}', '{}'),
      draftFromSelectedClaimsPrompt({ ...stage, selectedClaims: [{ text: 'c', classification: 'STRONG', dominant_component: 'x', reason: 'r' }], avoidClaims: [] } as never),
    ];
    for (const p of prompts) {
      const stripped = p.split(STATEMENT_PARAGRAPHS).join('').split(allInstructions(BUILTIN_AI_CONTEXT, undefined)).join('');
      expect(stripped).not.toMatch(OLD);
    }
  });

  it('the targeted-turn draft branch also carries the PARAGRAPHS block (it no longer says Total: 3-5)', () => {
    const targeted = { isTargeted: true, targetDebater: 'Skeptic', moderator: 'x', question: 'q' } as never;
    const p = draftStagePrompt({ ...stage, pendingIntervention: targeted } as never, '{}', '{}');
    expect(p).toContain(statementParagraphs(undefined, targeted));
    expect(p).not.toContain('Total: 3-5');
  });

  it('the validator retry hint no longer tells a retry to write 3-5 paragraphs regardless of length', async () => {
    const { buildRepairPrompt } = await import('./turnValidator/repair.js');
    const v = { repairHints: ['x'], dimensions: { schema: { pass: true }, grounding: { pass: true }, advancement: { pass: true }, clarifies: { pass: true } } } as never;
    const text = buildRepairPrompt('base', v, 1);
    expect(text).not.toMatch(OLD);
    expect(text).toContain('over about 120 words');
  });
});

describe('warnUnparagraphed counts words by any whitespace (Quality p/132#291)', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it('151 words with double spaces and single newlines inside the block warn', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const text = Array.from({ length: 151 }, (_, i) => `w${i}`).map((w, i) => (i % 10 === 9 ? w + '\n' : w)).join('  ');
    expect(warnUnparagraphed(text)).toBe(true);
  });
  it('150 words with leading and trailing whitespace do not warn', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const text = '   ' + Array.from({ length: 150 }, (_, i) => `w${i}`).join('   ') + '  \n ';
    expect(warnUnparagraphed(text)).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the cached-envelope draft prompt (envelopes.ts) carries the same rules', () => {
  it('has the PARAGRAPHS block and no fixed 3-5 rule, with and without a targeted intervention', async () => {
    const { draftStageEnvelope } = await import('./envelopes.js');
    const stage = { label: 'Sentinel', pov: 'safetyist', soul: POVER_INFO['safetyist'], camps: BUILTIN_AI_CONTEXT, personality: 'careful', topic: 'T', taxonomyContext: 'c', recentTranscript: 't', focusPoint: 'f', addressing: 'general', phase: 'argumentation' };
    const targeted = { isTargeted: true, targetDebater: 'Skeptic', moderator: 'x', question: 'q', move: 'REBUT', directive: 'd' };
    for (const input of [stage, { ...stage, pendingIntervention: targeted }]) {
      const env = draftStageEnvelope(input as never, '{}', '{}');
      const text = JSON.stringify(env);
      expect(text).toContain('PARAGRAPHS (readability)');
      expect(text).not.toMatch(/MUST contain 3|3-5 paragraphs\)/);
    }
  });
});
