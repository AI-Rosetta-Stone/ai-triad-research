// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: runs a fixture pack; BUILTIN_AI_CONTEXT is used for its names, to assert none of them reaches a prompt

// @vitest-environment node
// t/2779 (3 A exit proof, first part): a pack with other camp keys runs a whole debate, from a topic and from a document, with the AI calls
// stubbed, loaded the way the command line loads it (selectTopic). No prompt holds a word of the AI topic, and the pack's wording reaches them.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('./calibrationLogger.js', async (importOriginal) =>
  (await import('./__tests__/hermeticCalibration.js')).hermeticCalibrationLogger(importOriginal));

/** Reads of the built-in persona table and calls of the loaders that build a legacy (three AI camps) taxonomy (t/3133 item 5). */
const builtinUse = vi.hoisted(() => [] as string[]);
vi.mock('./poverInfo.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./poverInfo.js')>();
  return { ...real, POVER_INFO: new Proxy(real.POVER_INFO, { get: (table, key) => { builtinUse.push(`POVER_INFO.${String(key)}`); return Reflect.get(table, key); } }) };
});
vi.mock('./taxonomyLoader.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./taxonomyLoader.js')>();
  const recorded = <A extends unknown[], R>(name: string, load: (...args: A) => R) => (...args: A): R => { builtinUse.push(name); return load(...args); };
  return { ...real, loadTaxonomy: recorded('loadTaxonomy', real.loadTaxonomy), loadTaxonomyAt: recorded('loadTaxonomyAt', real.loadTaxonomyAt), legacyTaxonomy: recorded('legacyTaxonomy', real.legacyTaxonomy) };
});

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { DebateEngine, type DebateConfig } from './debateEngine.js';
import { loadTaxonomyFor } from './taxonomyLoader.js';
import { selectTopic, type SelectedTopic } from './topicSelect.js';
import type { DebateSession } from './types.js';

const PACK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');
const DOCUMENT = 'Tidal arrays in the northern strait produced 40 GWh in 2025.';

interface Run { session: DebateSession; prompts: string[] }

async function run(topic: SelectedTopic, extra: Partial<DebateConfig>, reply: (prompt: string) => string = () => '{"response":"stub"}'): Promise<Run> {
  const prompts: string[] = [];
  const adapter = { generateText: async (prompt: string) => { prompts.push(prompt); return reply(prompt); }, registry: { backends: [], models: [] } };
  const config: DebateConfig = {
    topic: topic.ctx.issue, sourceType: 'topic', activePovers: topic.defaultSeats, model: 'gemini-2.0-flash', rounds: 2, responseLength: 'medium',
    domainPhrase: topic.domainPhrase, personas: topic.personas, ...extra,
  };
  const session = await new DebateEngine(config, adapter as never, loadTaxonomyFor(topic.ctx), topic.ctx).run();
  return { session, prompts };
}

/** The AI topic's camp keys, labels, id prefixes and domain phrase, and the bare word AI ("an AI debater" is true of the debater on any topic). */
const aiWords = new RegExp([
  ...BUILTIN_AI_CONTEXT.camps.flatMap(c => [c.key, c.label, `\\b${c.prefix}-`]), BUILTIN_AI_CONTEXT.domainPhrase, '\\bAI\\b(?! debater)',
  // Subject words, legacy ids and persona names of the AI topic (Platform Architect, t/3133).
  '\\b(?:sit-)?cc-\\d', '\\b(?:LLMs?|GPT|Anthropic|OpenAI|ImageNet|AGI|Prometheus|Sentinel|Cassandra)\\b', '[Ff]rontier', '[Ss]uperintelligen',
].join('|'), 'g');
/** Every distinct leaked word with its surroundings, so one run lists all of them. */
const leaks = (prompts: string[]): string[] => [...new Map(prompts.flatMap(p => [...p.matchAll(aiWords)]
  .map(m => [m[0], p.slice(Math.max(0, m.index - 80), m.index + 80)] as const))).values()];

describe('a whole debate on another topic pack (t/2779)', () => {
  let topic: SelectedTopic;
  let fromTopic: Run;
  let fromDocument: Run;
  beforeAll(async () => {
    topic = await selectTopic(PACK, PACK);
    builtinUse.length = 0;
    fromTopic = await run(topic, {});
    fromDocument = await run(topic, { sourceType: 'document', sourceContent: DOCUMENT });
  }, 60_000);

  it('seats the pack\'s camps, and each of them speaks', () => {
    expect(topic.defaultSeats).toEqual(['builder', 'steward', 'witness']);
    for (const { session } of [fromTopic, fromDocument]) {
      expect(new Set(session.transcript.map(e => e.speaker))).toEqual(new Set([...topic.defaultSeats, 'system', 'moderator']));
      expect(session.transcript.at(-1)?.type).toBe('concluding');
    }
  });

  it('reads nothing from the built-in persona table and loads no legacy taxonomy', async () => {
    expect(builtinUse).toEqual([]);
    // The recorders do see a use when there is one.
    const { POVER_INFO } = await import('./types.js');
    expect(POVER_INFO.accelerationist).toBeDefined();
    expect(builtinUse).toEqual(['POVER_INFO.accelerationist']);
  });

  it('puts no word of the AI topic in any prompt, the glossary\'s included', () => {
    for (const { prompts } of [fromTopic, fromDocument]) {
      expect(prompts.some(p => p.startsWith('You are building a glossary'))).toBe(true);
      expect(leaks(prompts)).toEqual([]);
    }
  });

  it('gives the glossary neutral examples', () => {
    const glossary = fromTopic.prompts.find(p => p.startsWith('You are building a glossary'));
    expect(glossary).toContain('"the night-rate rule"');
    expect(glossary).not.toContain('weight escrow');
  });

  it('analyses the document', () => {
    expect(fromDocument.prompts.some(p => p.startsWith('You are a neutral analyst preparing a structured breakdown') && p.includes(DOCUMENT))).toBe(true);
  });

  it.each(['domainVocabulary', 'claimAttributionExamples'] as const)('renders the pack\'s %s', (slot) => {
    const text = slot === 'domainVocabulary' ? 'capacity factor' : 'The builder view is that the evidence supports acting now.';
    expect(fromTopic.prompts.some(p => p.includes(text))).toBe(true);
  });
});

/** Stubs with usable replies (t/3133): each debater cites only its own camp, so the engine's camp logic has something to act on. */
describe('the engine\'s camp logic on another topic pack (t/3133)', () => {
  let topic: SelectedTopic;
  let result: Run;
  beforeAll(async () => {
    topic = await selectTopic(PACK, PACK);
    let prefix = '';
    const reply = (prompt: string): string => {
      const brief = /situation brief for [^,]+, who represents the (\S+) perspective/.exec(prompt);
      if (brief) prefix = topic.ctx.camps.find(c => c.key === brief[1])?.prefix ?? '';
      if (prefix && prompt.includes('"grounding_confidence"')) {
        const why = 'This node carries the central claim the statement makes about the tidal array.';
        return JSON.stringify({ taxonomy_refs: ['desires-001', 'beliefs-002', 'intentions-003'].map(n => ({ node_id: `${prefix}-${n}`, relevance: why })), policy_refs: [], grounding_confidence: 0.9 });
      }
      if (prompt.startsWith('You are an independent, neutral evaluator')) {
        return JSON.stringify({ cruxes: [], claims: [], overall_assessment: { strongest_unaddressed_claim_id: null, debate_is_engaging_real_disagreement: true, notes: 'stub' } });
      }
      if (prompt.includes('"areas_of_agreement"')) {
        // The model lists the two-camp agreement first; the one all three camps of this pack hold must be shown first.
        return JSON.stringify({ areas_of_agreement: [
          { point: 'Two camps agree the data is thin.', povers: ['builder', 'witness'] },
          { point: 'All three camps agree monitoring is needed.', povers: [...topic.ctx.campKeys] },
        ], areas_of_disagreement: [], cruxes: [], unresolved_questions: [] });
      }
      return '{"response":"stub","statement":"The tidal array has to be judged on what it delivers to the strait."}';
    };
    result = await run(topic, { rounds: 9, enableInsularityIntervention: true }, reply);
  }, 60_000);

  it('answers debaters who cite only their own camp with a node from another camp of the pack', () => {
    const injected = result.prompts.flatMap(p => [...p.matchAll(/=== CROSS-CAMP PERSPECTIVE ===\nThe following perspective from the (\S+) camp[^\n]*\n- \[(\S+)\]/g)]);
    expect(injected.length).toBeGreaterThan(0);
    for (const [, camp, nodeId] of injected) {
      expect(topic.ctx.campKeys).toContain(camp);
      expect(nodeId.startsWith(`${topic.ctx.camps.find(c => c.key === camp)!.prefix}-`)).toBe(true);
    }
  });

  it('orders the synthesis by the pack\'s camps: what all of them hold comes first', () => {
    const synthesis = (result.session.transcript.at(-1)?.metadata as { synthesis: { areas_of_agreement: { point: string }[] } }).synthesis;
    expect(synthesis.areas_of_agreement.map(a => a.point)).toEqual(['All three camps agree monitoring is needed.', 'Two camps agree the data is thin.']);
  });

  it('shows each debater every camp\'s reading of a situation (t/3264)', () => {
    const readings = ['Builder', 'Steward', 'Witness'].map(camp => `How the ${camp} camp reads this situation.`);
    const withSituations = result.prompts.filter(p => p.includes('[sit-001]') && p.includes('=== SITUATIONS'));
    expect(withSituations.length).toBeGreaterThan(0);
    for (const prompt of withSituations) for (const reading of readings) expect(prompt).toContain(reading);
  });

  it('puts no word of the AI topic in any of those prompts either', () => {
    expect(leaks(result.prompts)).toEqual([]);
  });
});
