import { describe, it, expect, beforeEach } from 'vitest';
import { runSynthesisPhases, type SynthesisInput } from './synthesisPhases.js';
import { FINISHED_STEP_DEBATES, finishedStepsFor, resetFinishedSteps } from './synthesisFinishedSteps.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { registerDynamicModels, clearDynamicModels } from '../ai-client/registry.js';

// t/3728: a synthesis that fails at a later step starts there when run again, as long as nothing sent to the model has changed.
const EXTRACT = JSON.stringify({ areas_of_agreement: [], areas_of_disagreement: [{ point: 'Permits', positions: [] }], unresolved_questions: [] });
const MAP = JSON.stringify({ argument_map: [{ claim_id: 'C1', claim: 'A permit is needed', claimant: 'safetyist' }] });
const EVAL = JSON.stringify({ preferences: [{ conflict: 'a', prevails: 'b', criterion: 'c', rationale: 'd' }] });

const input = (over: Partial<SynthesisInput> = {}): SynthesisInput => ({ camps: BUILTIN_AI_CONTEXT, topic: 'A made-up question', transcript: 'S1: something was said.', debateId: 'd1', model: 'm1', ...over });

/** A model that answers by step; `cut` names the step whose reply stops at the output limit. */
function model(replies: Partial<Record<'extract' | 'map' | 'evaluate', string>> = {}, cut?: 'extract' | 'map' | 'evaluate') {
  const calls: string[] = [];
  const texts = { extract: EXTRACT, map: MAP, evaluate: EVAL, ...replies };
  const generate = async (_prompt: string, label: string) => {
    const step = /Extract/.test(label) ? 'extract' : /Map/.test(label) ? 'map' : 'evaluate';
    calls.push(step);
    return { text: texts[step], stopReason: step === cut ? 'max_tokens' : 'end_turn' };
  };
  return { calls, generate };
}

const failAtMap = async (over?: Partial<SynthesisInput>) => {
  await expect(runSynthesisPhases(input(over), model({}, 'map').generate)).rejects.toThrow(/cut off/);
};

describe('finished synthesis steps (t/3728)', () => {
  beforeEach(() => { resetFinishedSteps(); clearDynamicModels(); });

  it('runs a failed synthesis again from the step that failed', async () => {
    await failAtMap();
    const again = model();
    const result = await runSynthesisPhases(input(), again.generate);
    expect(again.calls).toEqual(['map', 'evaluate']);
    expect(result.rawResponses.extract).toBe(EXTRACT);
    expect(result.stopReasons['synthesis.extract']).toBe('end_turn');
  });

  it('asks every step again when the debate, the model or the debate id differs', async () => {
    for (const changed of [{ transcript: 'S1: something else.' }, { model: 'm2' }, { debateId: 'd2' }]) {
      resetFinishedSteps();
      await failAtMap();
      const again = model();
      await runSynthesisPhases(input(changed), again.generate);
      expect(again.calls).toEqual(['extract', 'map', 'evaluate']);
    }
  });

  it('asks afresh after a synthesis that succeeded', async () => {
    await runSynthesisPhases(input(), model().generate);
    const again = model();
    await runSynthesisPhases(input(), again.generate);
    expect(again.calls).toEqual(['extract', 'map', 'evaluate']);
  });

  it('does not keep a reply that had to be salvaged', async () => {
    const broken = EXTRACT.slice(0, -1); // the lists can be salvaged; the reply is not whole
    await expect(runSynthesisPhases(input(), model({ extract: broken }, 'map').generate)).rejects.toThrow(/cut off/);
    const again = model();
    await runSynthesisPhases(input(), again.generate);
    expect(again.calls[0]).toBe('extract');
  });

  it('keeps a fixed number of debates and drops the oldest first', () => {
    for (let i = 0; i <= FINISHED_STEP_DEBATES; i++) finishedStepsFor(`d${i}`).keep('synthesis.extract', 'm', 'p', { text: `${i}` });
    expect(finishedStepsFor('d0').find('synthesis.extract', 'm', 'p')).toBeUndefined();
    expect(finishedStepsFor('d1').find('synthesis.extract', 'm', 'p')?.text).toBe('1');
  });

  it('names a model found on an Ollama server by its own name, and says to run again', async () => {
    const [found] = registerDynamicModels('ollama', [{ name: 'made-up:7b' }], { baseUrl: 'http://localhost:11434' });
    await expect(runSynthesisPhases(input({ model: found.id }), model({}, 'extract').generate))
      .rejects.toMatchObject({ problem: expect.stringMatching(/^The reply from made-up:7b was cut off.*Run it again.*the debate is unchanged\.$/) });
  });
});
