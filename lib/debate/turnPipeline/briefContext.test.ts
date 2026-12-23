// t/2924 item 2 (Main CL t/2924#5): the brief loses the drafter's rules and keeps every fact; plan and draft keep the context byte for byte.
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { runTurnPipeline } from '../turnPipeline.js';
import { buildStageInput } from './runTurn-stages.js';
import { makeBaseInput, makeGenerate } from './__tests__/testHarness.js';
import { formatCommitments, formatEstablishedPoints } from '../argumentNetwork/prompts.js';
import { formatConcessionCandidatesHint } from '../argumentNetwork/ledger.js';
import { briefContextOf, REPETITION_AND_CONSISTENCY_RULES, ESTABLISHED_POINTS_RULES, FACT_CHECK_RULE, STEELMAN_GIFT_RULES, CONCESSION_RULES, CONCESSION_FIELD_RULE } from '../drafterRules.js';

const nodes = [
  { id: 'AN-1', text: 'Licensing entrenches incumbents', speaker: 'safetyist', verification_status: 'false', verification_evidence: 'Checked', computed_strength: 0.9 },
  { id: 'AN-2', text: 'Open weights widen audits', speaker: 'safetyist', steelman_of: 'accelerationist', computed_strength: 0.8 },
];
const commitments = formatCommitments({ asserted: ['Audits matter'], conceded: ['Costs are real'], challenged: [] });
const established = formatEstablishedPoints(nodes, 'accelerationist', BUILTIN_AI_CONTEXT);
const concession = formatConcessionCandidatesHint(nodes, [], 'accelerationist');
const RULES = [REPETITION_AND_CONSISTENCY_RULES, ...ESTABLISHED_POINTS_RULES, FACT_CHECK_RULE, ...STEELMAN_GIFT_RULES, ...CONCESSION_RULES, CONCESSION_FIELD_RULE];
const FACTS = ['Audits matter', 'Costs are real', 'Licensing entrenches incumbents', '[FACT-CHECKED FALSE', 'Open weights widen audits', 'AN-1', 'AN-2', "Another debater has stated your camp's position", 'Grounding'];

beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('briefContextOf', () => {
  const full = commitments + established + concession;
  it('removes each rule the formatters wrote and keeps every fact', () => {
    for (const rule of RULES) expect(full).toContain(rule);
    const brief = briefContextOf(full);
    for (const rule of RULES) expect(brief).not.toContain(rule);
    for (const fact of FACTS.filter(f => full.includes(f))) expect(brief).toContain(fact);
    expect(brief).toContain('Points you have already made:');
    expect(brief).toContain('Well-supported opponent claims this debater has not attacked or conceded:');
    expect(brief).not.toContain('concession_considered');
  });
  it('leaves a context with none of the blocks unchanged', () => {
    expect(briefContextOf('TAXONOMY\n[acc-beliefs-001] x')).toBe('TAXONOMY\n[acc-beliefs-001] x');
  });
});

describe('the pipeline (envelope path): brief gets the facts, plan and draft keep the context', () => {
  const input = () => makeBaseInput({ commitmentContext: commitments, establishedPoints: established, concessionHint: concession });

  it('differs only in the brief: the plan and draft envelopes carry the context byte for byte', async () => {
    const context = buildStageInput(input()).taxonomyContext;
    expect(context).toContain(commitments + established);
    const gen = makeGenerate();
    const envelopes = new Map<string, string>();
    const envelopeGenerate = vi.fn(async (request: { envelope: { layer3_turn: string } }, label: string) => {
      const stage = label.split(' ').pop() as string;
      envelopes.set(stage, envelopes.get(stage) ?? request.envelope.layer3_turn);
      return { text: await (gen as unknown as (p: string, m: string, o: object, l: string) => Promise<string>)('', 'm', {}, label) };
    });
    await runTurnPipeline(input(), gen, undefined, envelopeGenerate as never);
    expect(envelopes.get('brief')).toContain(briefContextOf(context));
    for (const rule of RULES) expect(envelopes.get('brief')).not.toContain(rule);
    expect(envelopes.get('plan')).toContain(context);
    expect(envelopes.get('draft')).toContain(context);
  });

  it('on the prompt path the brief keeps the rules, since no later stage receives the context', async () => {
    const gen = makeGenerate();
    await runTurnPipeline(input(), gen);
    const calls = (stage: string) => (gen as unknown as { mock: { calls: string[][] } }).mock.calls.find(c => c[3].endsWith(stage)) as string[];
    expect(calls(' brief')[0]).toContain(buildStageInput(input()).taxonomyContext);
    expect(calls(' plan')[0]).not.toContain(REPETITION_AND_CONSISTENCY_RULES);
    expect(calls(' draft')[0]).not.toContain(REPETITION_AND_CONSISTENCY_RULES);
  });
});
