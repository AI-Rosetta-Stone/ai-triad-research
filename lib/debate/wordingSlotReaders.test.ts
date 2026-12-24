// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: reads the fixture pack; BUILTIN_AI_CONTEXT is the AI topic the rules are about

// @vitest-environment node
// t/3102: every wording slot the behaviour revision hashes reaches a debate prompt, another topic never gets the code's AI text,
// and the AI topic keeps its bytes when its wording file lacks a slot.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record }) }));

import { BUILTIN_AI_CONTEXT, WORDING_SLOTS, createTopicContext, parseTopicManifest, type TopicContext } from '../topic/browser.js';
import { extractClaimsPrompt } from './argumentNetwork/prompts.js';
import { topicScopeExtractionPrompt, extractTopicStructurePrompt } from './prompts/topic-crux.js';
import { moderatorSelectionPrompt, newsReportPrompt } from './prompts/moderator.js';
import { reflectionPrompt } from './prompts/reflection.js';
import { selectReframingMetaphor } from './prompts/turn.js';
import type { PovInfo } from './types.js';
import { validateCondensedSteelman } from './harvestUtils.js';

const PACK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');
const manifest = parseTopicManifest(JSON.parse(fs.readFileSync(path.join(PACK, 'topic.json'), 'utf8')), 'pack-a');
const S = (slot: string): string => `SENTINEL-${slot}`;
const METAPHOR = { source: 'Tide Table', prompt: S('reframingMetaphors'), reveals: 'r', challenges: 'c' };
const WORDED: TopicContext = createTopicContext(manifest, { packRoot: PACK, wording: {
  reframingMetaphors: [METAPHOR],
  domainVocabulary: [{ term: S('domainVocabulary'), definition: 'd' }],
  cruxExamples: [{ topic: S('cruxExamples'), analysis: '{}' }],
  audienceDeltas: { general_public: S('audienceDeltas') },
  topicStructureExamples: S('topicStructureExamples'),
  claimAttributionExamples: [{ campKey: 'builder', bdiCategory: 'beliefs', text: S('claimAttributionExamples') }],
  reflectionDescriptionExample: S('reflectionDescriptionExample'),
} });
const BARE: TopicContext = createTopicContext(manifest, { packRoot: PACK });

const scope = (c: TopicContext): string => topicScopeExtractionPrompt(c, 'Tides');
const structure = (c: TopicContext): string => extractTopicStructurePrompt('Tides', c);
const selection = (c: TopicContext): string => moderatorSelectionPrompt(c, 't', ['builder', 'steward'], '', '', undefined, selectReframingMetaphor([], 0, c));
const news = (c: TopicContext): string => newsReportPrompt(c, 'Tides', '{}', 'a', 'h');
const reflection = (c: TopicContext): string => reflectionPrompt(c, 'Builder', 'builder', 'p', 'Tides', [], 'transcript', undefined, undefined, undefined, undefined, undefined, undefined,
  { label: 'Builder', pov: 'builder', color: '', personality: 'p', voice: {}, anti_patterns: [], boundaries: { hardcoded: [], softcoded: [] }, value_hierarchy: [], epistemic_stance: [], doctrinal_boundaries: [] } as unknown as PovInfo, undefined, undefined, c.domainPhrase);
const extraction = (c: TopicContext): string => extractClaimsPrompt('A statement.', 'Builder', [], 'policymakers', 'Tides', true, c);

const READERS: Record<string, (c: TopicContext) => string> = {
  reframingMetaphors: selection, domainVocabulary: extraction, cruxExamples: scope, audienceDeltas: news,
  topicStructureExamples: structure, claimAttributionExamples: extraction, reflectionDescriptionExample: reflection,
};
const ALL = [scope, structure, selection, news, reflection];
const AI_TEXT = /\bAI\b|artificial intelligence|METAPHOR REFRAMING|TARGET AUDIENCE|=== EXAMPLES ===|EXAMPLE [123] \(|EXAMPLE \(correct\)/;

describe('the pack\'s wording slots (t/3102)', () => {
  const engineSlots = WORDING_SLOTS.filter(s => s.promptInput && s.usedBy.some(u => u.startsWith('lib/debate'))).map(s => s.id);

  it.each(engineSlots)('%s is read by a debate prompt', (id) => {
    expect(READERS[id], `no prompt reads ${id}`).toBeDefined();
    expect(READERS[id](WORDED)).toContain(S(id));
  });

  it('never give a topic without them the built-in AI text', () => {
    for (const prompt of ALL) expect(prompt(BARE).replaceAll('an AI debater', '')).not.toMatch(AI_TEXT); // the debater is an AI on every topic
    expect(selectReframingMetaphor([], 0, BARE)).toBeNull();
    expect(scope(BARE)).toContain('"constraint_confidence"');
  });
});

describe('the AI topic (t/3102#3)', () => {
  it('renders the same bytes when its wording file lacks these slots, and warns', () => {
    const partial: TopicContext = { ...BUILTIN_AI_CONTEXT, wording: () => undefined, wordingSlots: { campVoice: {} } };
    record.mockClear();
    for (const prompt of ALL) expect(prompt(partial)).toBe(prompt(BUILTIN_AI_CONTEXT));
    const warned = record.mock.calls.map(c => (c[0] as { data: { slot: string } }).data.slot);
    expect(new Set(warned)).toEqual(new Set(['reframingMetaphors', 'cruxExamples', 'audienceDeltas', 'topicStructureExamples', 'reflectionDescriptionExample']));
  });
});

describe('the steelman vocabulary (t/3102)', () => {
  const text = 'The harbour should be measured before any turbine is placed in it, however long that takes.';
  const vocabWarning = (topic: TopicContext, camp: string): boolean => validateCondensedSteelman(text, text, camp, topic).some(w => w.includes('vocabulary'));

  it('is the pack\'s own, and a camp without a list is not checked', () => {
    const pack = createTopicContext(manifest, { packRoot: PACK, wording: { steelmanVocabulary: { builder: ['Turbine'], steward: ['seabed'] } } });
    expect(vocabWarning(pack, 'builder')).toBe(false);
    expect(vocabWarning(pack, 'steward')).toBe(true);
    expect(vocabWarning(pack, 'witness')).toBe(false);
    expect(vocabWarning(BARE, 'steward')).toBe(false);
  });
});
