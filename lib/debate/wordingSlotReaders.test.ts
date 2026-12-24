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
  { label: 'Builder', pov: 'builder', color: '', personality: 'p', voice: {}, anti_patterns: [], boundaries: { hardcoded: [], softcoded: [] }, value_hierarchy: [], epistemic_stance: [], doctrinal_boundaries: [] } as unknown as PovInfo);
const extraction = (c: TopicContext): string => extractClaimsPrompt('A statement.', 'Builder', [], 'policymakers', 'Tides', true, c);

const READERS: Record<string, (c: TopicContext) => string> = {
  reframingMetaphors: selection, domainVocabulary: extraction, cruxExamples: scope, audienceDeltas: news,
  topicStructureExamples: structure, claimAttributionExamples: extraction, reflectionDescriptionExample: reflection,
};
const ALL = [scope, structure, selection, news, reflection];
const AI_TEXT = /\bAI\b|artificial intelligence|METAPHOR REFRAMING|ML engineers|RLHF|compute economics|=== EXAMPLES ===|EXAMPLE [123] \(|EXAMPLE \(correct\)/;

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

describe('a news report audience the pack has no text for (t/3107)', () => {
  const AUDIENCES = ['policymakers', 'academic_community', 'technical_researchers', 'industry_leaders', 'general_public'] as const;
  const report = (c: TopicContext, a: (typeof AUDIENCES)[number]): string => newsReportPrompt(c, 'Tides', '{}', 'a', 'h', undefined, undefined, a);
  const warnedSlots = (): string[] => record.mock.calls.map(c => (c[0] as { data: { slot: string } }).data.slot);

  it.each(AUDIENCES)('gets a neutral text for %s on another topic', (audience) => {
    expect(report(BARE, audience)).toContain('### AUDIENCE SPECIFIC ORIENTATION\nTARGET AUDIENCE: ');
    expect(report(BARE, audience)).not.toMatch(AI_TEXT);
  });

  it('opens with the topic\'s own beat, and keeps the AI topic\'s', () => {
    const opening = (c: TopicContext): string => news(c).split('\n')[0];
    expect(opening(BARE)).toContain(`who covers ${BARE.domainPhrase} for`);
    expect(opening({ ...BARE, domainPhrase: '' })).toContain('who covers public policy for');
    expect(opening(BUILTIN_AI_CONTEXT)).toContain('who covers technology policy for');
  });

  it('warns once for a topic with no wording file, and not for the AI topic without one', () => {
    const fresh = createTopicContext(manifest, { packRoot: PACK });
    record.mockClear();
    report(fresh, 'policymakers');
    report(fresh, 'policymakers');
    expect(warnedSlots()).toEqual(['audienceDeltas']);
    record.mockClear();
    report(BUILTIN_AI_CONTEXT, 'policymakers');
    expect(warnedSlots()).toEqual([]);
  });

  it('warns for an audience the pack lacks, on another topic and on the AI topic', () => {
    const pack = createTopicContext(manifest, { packRoot: PACK, wording: { audienceDeltas: { general_public: S('audienceDeltas') } } });
    record.mockClear();
    expect(report(pack, 'policymakers')).toContain('officials who brief them');
    expect(warnedSlots()).toEqual(['audienceDeltas.policymakers']);
    const ai: TopicContext = { ...BUILTIN_AI_CONTEXT, wording: ((id: string) => (id === 'audienceDeltas' ? { general_public: 'x' } : undefined)) as TopicContext['wording'], wordingSlots: { audienceDeltas: {} } };
    record.mockClear();
    expect(report(ai, 'technical_researchers')).toContain('ML engineers');
    expect(warnedSlots()).toContain('audienceDeltas.technical_researchers');
  });
});

describe('claim extraction on another topic without the slots (t/3120)', () => {
  it('warns that it uses the neutral wording', () => {
    const fresh = createTopicContext(manifest, { packRoot: PACK });
    record.mockClear();
    extraction(fresh);
    expect(record.mock.calls.map(c => (c[0] as { data: { slot: string } }).data.slot)).toEqual(['domainVocabulary', 'claimAttributionExamples']);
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

  it('warns when the AI topic falls back to the code\'s list', () => {
    const ai: TopicContext = { ...BUILTIN_AI_CONTEXT, wording: () => undefined, wordingSlots: { campVoice: {} } };
    record.mockClear();
    validateCondensedSteelman(text, text, 'safetyist', ai);
    expect(record.mock.calls.map(c => (c[0] as { data: { slot: string } }).data.slot)).toEqual(['steelmanVocabulary']);
  });
});
