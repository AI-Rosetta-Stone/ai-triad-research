// t/2923: every opening cell, by audience, through the real draft builders (Main CL, t/2923#5).
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { describe, expect, it } from 'vitest';
import { draftStagePrompt } from './prompts.js';
import { draftStageEnvelope } from './envelopes.js';
import { allInstructions, ADVANCE_RULE, CONCLUDING_ADVANCE_RULE, MUST_CORE_BEHAVIORS } from './prompts/shared-instructions.js';
import { AUDIENCE_LEAD_SENTENCE, getReadingLevel } from './prompts/shared-helpers.js';
import { openingCell, limitsParagraphOne } from './openingRule.js';
import { validateTurn, resolveTurnValidationConfig } from './turnValidator.js';
import { DIRECT_RESPONSE_PATTERNS } from './moderator.js';
import { DEBATE_AUDIENCES } from './types.js';
import type { StagePromptInput } from './prompts.js';

const PHASES = ['confrontation', 'argumentation', 'concluding'] as const;
const VERDICT = 'what is your verdict, in one sentence?';
const LIMIT = 'Paragraph 1 (exactly 2-3 sentences)';
const INDUSTRY_STYLE_LEAD = 'Lead with the business conclusion.';

const directive = (move: keyof typeof DIRECT_RESPONSE_PATTERNS, isTargeted: boolean, pattern = DIRECT_RESPONSE_PATTERNS[move]) =>
  ({ move, family: 'elicitation', targetDebater: 'Sentinel', isTargeted, directResponsePattern: pattern });

const DIRECTIVES = {
  none: undefined,
  selfOwnLength: directive('COMMIT', true),
  selfNoLength: directive('CHALLENGE', true),
  selfNoPattern: directive('CHALLENGE', true, ''),
  other: directive('CHALLENGE', false),
} as const;

const base = (audience: string, phase: string, pi: unknown): StagePromptInput => ({
  label: 'Prometheus', pov: 'accelerationist', personality: 'p', topic: 'Should labs be licensed?', taxonomyContext: 'TAXONOMY',
  recentTranscript: 'T', focusPoint: 'licensing', addressing: 'general', phase, audience, pendingIntervention: pi, soul: {} as never, camps: BUILTIN_AI_CONTEXT,
}) as unknown as StagePromptInput;

const render = {
  prompt: (i: StagePromptInput) => draftStagePrompt(i, '{}', '{}'),
  envelope: (i: StagePromptInput) => Object.values(draftStageEnvelope(i, '{}', '{}')).filter(v => typeof v === 'string').join('\n'),
};

describe('openingRule (t/2923)', () => {
  it('picks one cell by priority', () => {
    expect(openingCell({ phase: 'concluding', pendingIntervention: DIRECTIVES.selfOwnLength })).toBe('self');
    expect(openingCell({ phase: 'concluding', pendingIntervention: DIRECTIVES.other })).toBe('directed');
    expect(openingCell({ phase: 'concluding', pendingIntervention: DIRECTIVES.selfNoPattern })).toBe('directed');
    expect(openingCell({ phase: 'concluding' })).toBe('concluding');
    expect(openingCell({ phase: 'argumentation' })).toBe('default');
  });
  it('adds the 2-3 sentence limit only to a targeted directive whose pattern sets no length', () => {
    expect(limitsParagraphOne(DIRECTIVES.selfOwnLength)).toBe(false);
    expect(limitsParagraphOne(DIRECTIVES.selfNoLength)).toBe(true);
    expect(limitsParagraphOne(DIRECTIVES.selfNoPattern)).toBe(true);
    expect(limitsParagraphOne(DIRECTIVES.other)).toBe(false);
  });
  it('every audience lead sentence is part of its reading level, and omitting it removes only that', () => {
    for (const [audience, lead] of Object.entries(AUDIENCE_LEAD_SENTENCE)) {
      const full = getReadingLevel(audience as never);
      expect(full).toContain(lead);
      expect(getReadingLevel(audience as never, 0, true)).toBe(full.replace(lead as string, ''));
    }
  });
});

for (const builder of ['prompt', 'envelope'] as const) {
  describe(`draft ${builder}: one paragraph-1 instruction per cell, by audience (t/2923)`, () => {
    for (const audience of DEBATE_AUDIENCES.map(a => a.id)) {
      for (const phase of PHASES) {
        for (const [name, pi] of Object.entries(DIRECTIVES)) {
          it(`${audience} / ${phase} / ${name}`, () => {
            const input = base(audience, phase, pi);
            const out = render[builder](input);
            const cell = openingCell(input);
            const lead = AUDIENCE_LEAD_SENTENCE[audience as keyof typeof AUDIENCE_LEAD_SENTENCE];
            if (lead) expect(out.includes(lead)).toBe(cell === 'default');
            if (builder === 'prompt' && audience === 'industry_leaders') expect(out.includes(INDUSTRY_STYLE_LEAD)).toBe(cell === 'default');
            // verdict (prompt) / convergence line (envelope): concluding turns only, never under a directive pattern
            const closing = builder === 'prompt' ? VERDICT : 'Focus on convergence.';
            expect(out.includes(closing)).toBe(phase === 'concluding' && cell !== 'self');
            if (builder === 'prompt' && phase === 'concluding') {
              expect(out.includes('After that opening, give your direct answer')).toBe(cell === 'directed');
            }
            const limit = builder === 'prompt' ? LIMIT : 'short — 2-3 sentences max';
            expect(out.includes(limit)).toBe(limitsParagraphOne(pi));
            if (name === 'selfOwnLength') expect(out).not.toMatch(/those 2-3 sentences|State your position and one reason/);
            if (pi?.directResponsePattern && pi.isTargeted) expect(out).toContain(pi.directResponsePattern);
            // item 3: exactly one of the two advance rules, by phase
            expect(out.includes(ADVANCE_RULE)).toBe(phase !== 'concluding');
            expect(out.includes(CONCLUDING_ADVANCE_RULE)).toBe(phase === 'concluding');
          });
        }
      }
    }
  });
}

describe('novelty hint (t/2923 item 3)', () => {
  const prior = { id: 'p', type: 'statement', speaker: 'accelerationist', content: 'c', taxonomy_refs: [{ node_id: 'acc-B-001', relevance: 'prior' }] };
  const hints = async (phase: string) => (await validateTurn({
    statement: 'One.\n\nTwo.\n\nThree.', taxonomyRefs: [{ node_id: 'acc-B-001', relevance: 'again' }], meta: {}, phase, speaker: 'accelerationist', round: 3,
    priorTurns: [prior], recentTurns: [], knownNodeIds: new Set(['acc-B-001']), policyIds: new Set<string>(), config: resolveTurnValidationConfig(), model: 'test',
  } as never)).repairHints.filter(h => h.includes('No new taxonomy_refs'));

  it('is raised in an argumentation turn and skipped in a concluding turn', async () => {
    expect(await hints('argumentation')).toHaveLength(1);
    expect(await hints('concluding')).toHaveLength(0);
  });
});

describe('advance rule placement (t/2923 item 3)', () => {
  it('is out of the static core and present in every non-concluding instruction set', () => {
    expect(MUST_CORE_BEHAVIORS).not.toContain('ADVANCE:');
    for (const phase of [undefined, 'confrontation', 'argumentation'] as const) expect(allInstructions(BUILTIN_AI_CONTEXT, phase)).toContain(ADVANCE_RULE);
    expect(allInstructions(BUILTIN_AI_CONTEXT, 'concluding')).toContain(CONCLUDING_ADVANCE_RULE);
    expect(allInstructions(BUILTIN_AI_CONTEXT, 'concluding')).not.toContain(ADVANCE_RULE);
  });
});
