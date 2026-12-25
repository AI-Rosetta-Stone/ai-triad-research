// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: runs a fixture pack; BUILTIN_AI_CONTEXT is used for its names, to assert none of them reaches a prompt

// @vitest-environment node
// t/3180: a freshly made topic (camps, personas and ideas, but no documents, dictionary, conflicts or policy actions) runs a short debate
// with the AI calls stubbed, on its own files only; and the plan made beforehand is a bound on the calls the debate makes.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('./calibrationLogger.js', async (importOriginal) =>
  (await import('./__tests__/hermeticCalibration.js')).hermeticCalibrationLogger(importOriginal));

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { clearGlobalRecorder, setGlobalRecorder } from '../flight-recorder/index.js';
import { DebateEngine, type DebateConfig } from './debateEngine.js';
import { campEntries } from './campAccessors.js';
import { planDebate } from './debatePlan.js';
import { computeDescriptionHash } from './debateTestedHash.js';
import { checkPersona } from './newTopic/checks.js';
import type { StepInput } from './newTopic/types.js';
import { loadTaxonomyFor, loadVocabularyDir } from './taxonomyLoader.js';
import { selectTopic, type SelectedTopic } from './topicSelect.js';

const PACK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');
const warnings: string[] = [];
let fresh: string;
let topic: SelectedTopic;

beforeAll(async () => {
  fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'new-topic-'));
  fs.cpSync(PACK, fresh, { recursive: true });
  for (const optional of ['conflicts', 'debates', 'sources', 'summaries', 'dictionary']) fs.rmSync(path.join(fresh, optional), { recursive: true, force: true });
  topic = await selectTopic(fresh, fresh);
  setGlobalRecorder({ record: (e: { level?: string; message?: string }) => { if (e.level === 'warn') warnings.push(String(e.message)); }, intern: () => 0, setEventContext: () => {}, clearEventContext: () => {} } as never);
});
afterAll(() => { clearGlobalRecorder(); fs.rmSync(fresh, { recursive: true, force: true }); });

/** Every reply is unusable, so the engine retries as often as it ever does: the high side of the call count. */
async function run(rounds: number): Promise<{ prompts: string[]; transcript: { speaker: string; type: string }[]; wording: Record<string, string> }> {
  const prompts: string[] = [];
  const adapter = { generateText: async (prompt: string) => { prompts.push(prompt); return '{"response":"stub","statement":"The array has to be judged on what it delivers."}'; }, registry: { backends: [], models: [] } };
  const config: DebateConfig = {
    topic: topic.ctx.issue, sourceType: 'topic', activePovers: topic.defaultSeats, model: 'gemini-2.0-flash', rounds, responseLength: 'medium',
    domainPhrase: topic.domainPhrase, personas: topic.personas,
  };
  const session = await new DebateEngine(config, adapter as never, loadTaxonomyFor(topic.ctx), topic.ctx).run();
  return { prompts, transcript: session.transcript, wording: session.idea_wording_hashes ?? {} };
}

describe('a debate on a freshly made topic (t/3180)', () => {
  it.each([1, 3])('runs %i round(s) to the end, within the plan made beforehand, with nothing from the AI topic', async (rounds) => {
    const plan = planDebate({ seats: topic.defaultSeats, rounds, model: 'gemini-2.0-flash' });
    const { prompts, transcript } = await run(rounds);
    expect(transcript.at(-1)?.type).toBe('concluding');
    for (const seat of topic.defaultSeats) expect(transcript.some(e => e.speaker === seat)).toBe(true);
    expect(prompts.length).toBeLessThanOrEqual(plan.length);
    // Four characters a token is the usual rough measure.
    expect(Math.max(...prompts.map(p => p.length)) / 4).toBeLessThan(plan[0].inputTokens);
    const ai = new RegExp(BUILTIN_AI_CONTEXT.camps.flatMap(c => [c.key, c.label, `\\b${c.prefix}-`]).join('|'));
    expect(prompts.filter(p => ai.test(p))).toEqual([]);
  }, 60_000);

  it('saves which wording of each idea it used, so a reworded one can be told apart (t/3327)', async () => {
    const { wording } = await run(1);
    const taxonomy = loadTaxonomyFor(topic.ctx);
    const nodes = campEntries(taxonomy).flatMap(c => c.nodes);
    const used = nodes.filter(n => wording[n.id]);
    expect(used.length).toBeGreaterThan(1);
    for (const node of used) expect(wording[node.id], node.id).toBe(computeDescriptionHash(node.description));
    expect(computeDescriptionHash(`${used[0].description} Reworded.`)).not.toBe(wording[used[0].id]);
  }, 60_000);

  it('plans more for more rounds and refuses a debate with no fixed number of them', () => {
    const calls = (rounds: number): number => planDebate({ seats: ['a', 'b', 'c'], rounds, model: 'm' }).length;
    expect(calls(3)).toBeGreaterThan(calls(1));
    expect(() => planDebate({ seats: ['a'], rounds: 1, model: 'm', adaptive: true })).toThrow(/no fixed number of rounds/);
  });

  it('says once that each optional file is missing, and reads it as empty', async () => {
    warnings.length = 0;
    await run(1);
    for (const missing of ['has no source evidence index', 'has no sources folder', 'has no conflicts']) {
      expect(warnings.filter(w => w.includes(missing)), missing).toHaveLength(1);
    }
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      expect(loadVocabularyDir(path.join(fresh, 'dictionary'))).toEqual({ standardized: [], colloquial: [] });
      expect(stderr.mock.calls.filter(c => String(c[0]).includes('No dictionary at'))).toHaveLength(1);
    } finally { stderr.mockRestore(); }
    expect(loadTaxonomyFor(topic.ctx).policyRegistry).toEqual([]);
  }, 60_000);

  it('has persona files that pass the checks of the persona setup step', () => {
    const input = { camps: topic.ctx.camps, keyTextAuthors: [], namesToAvoid: [] } as unknown as StepInput<'personas'>;
    for (const camp of topic.ctx.camps) {
      const soul = JSON.parse(fs.readFileSync(path.join(fresh, 'personas', `${camp.key}.soul.json`), 'utf-8'));
      expect(checkPersona(soul, input, camp).failures, camp.key).toEqual([]);
    }
  });
});
