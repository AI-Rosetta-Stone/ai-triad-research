// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2754 (TL review of #8452): a pack declares 2 to 5 camps, so every "allowed camps" list in a prompt names each declared camp, once, and no AI camp.
import { describe, it, expect } from 'vitest';
import type { CampSlice } from './campSlice.js';
import { crossCuttingNodePrompt, dolceComplianceRetryPrompt, midDebateGapPrompt, reflectionPrompt } from './prompts/reflection.js';
import { contextCompressionPrompt, documentClarificationPrompt, missingArgumentsPrompt, situationTopicSynthesisPrompt, synthMapPrompt } from './prompts/synthesis.js';
import { improveDebateTopicPrompt, topicScopeExtractionPrompt } from './prompts/topic-crux.js';
import { joinList } from './prompts/shared-helpers.js';
import { factCheckPrompt, situationClarificationPrompt, synthEvaluatePrompt } from './prompts/synthesis.js';
import { clarificationPrompt } from './prompts/turn.js';
import { inquirySynthesisPrompt } from './prompts/inquiry.js';
import { moderatorSelectionPrompt } from './prompts/moderator.js';
import { allInstructions } from './prompts/shared-instructions.js';
import { draftQualityCheckPrompt } from './prompts/turn-pipeline.js';
import { buildResearchBrief } from './researchBrief.js';
import { POVER_INFO } from './poverInfo.js';

const camps = (keys: string[]): CampSlice => ({
  id: 'harbour', campKeys: keys, camps: keys.map((key, i) => ({ key, label: key[0].toUpperCase() + key.slice(1), prefix: `c${i}` })),
}) as unknown as CampSlice;
const TWO = ['dredger', 'keeper'];
const FOUR = ['dredger', 'keeper', 'pilot', 'angler'];
const AI = /accelerationist|safetyist|skeptic/i;
const count = (text: string, part: string): number => text.split(part).length - 1;

describe.each([['two', TWO], ['four', FOUR]])('camp lists for a topic with %s camps (t/2754)', (word, keys) => {
  const ctx = camps(keys);
  const or = joinList(keys, ', ', ', or ');
  const and = joinList(keys, ', ', ', and ');
  const edit = { edit_type: 'revise', node_id: 'c0-beliefs-001', category: 'Beliefs', proposed_label: 'L', proposed_description: 'D', rationale: 'R' };

  const rendered = (): [string, string, string[]][] => [
    ['midDebateGap', midDebateGapPrompt(ctx, 'T', 'x', 'y', []), [keys.map(k => `"${k}"`).join(', ')]],
    ['crossCutting', crossCuttingNodePrompt(ctx, [], [], 'T'), keys.map(k => `"${k}": { "belief"`)],
    ['dolceRetry', dolceComplianceRetryPrompt(ctx, edit as never, [{ severity: 'error', rule: 'r', message: 'm' }] as never, 1), [`[${keys.join('|')}]`, or]],
    ['synthMap', synthMapPrompt(ctx, 'T', 'x', 'd'), [`"pov": "${keys.join(' or ')} or situations"`]],
    ['compression', contextCompressionPrompt(ctx, 'x'), [`(${ctx.camps.map(c => c.label).join(', ')}, Moderator)`]],
    ['documentClarification', documentClarificationPrompt(ctx, 'T', 'doc'), [`the ${word} perspectives (${keys.join(', ')})`]],
    ['missingArguments', missingArgumentsPrompt(ctx, 'T', 'n', 's'), [`one of ${word} perspectives — ${or} —`, `"side": "${keys.join(' or ')}"`]],
    ['topicScope', topicScopeExtractionPrompt(ctx, 'T'), [`between ${and} perspectives.`]],
    ['improveTopic', improveDebateTopicPrompt(ctx, 'T', 'harbour policy'), [`${word}-perspective debate`, `across ${and} viewpoints.`]],
    ['situationSynthesis', situationTopicSynthesisPrompt(ctx, { label: 'S', description: 'D', interpretations: Object.fromEntries(keys.map(k => [k, 'reading'])) }), [`${word}-way debate`]],
  ];

  it('names every declared camp once in each allowed list, and no AI camp', () => {
    for (const [name, text, lists] of rendered()) {
      for (const list of lists) expect(count(text, list), `${name}: ${list}`).toBeGreaterThan(0);
      expect(text, name).not.toMatch(AI);
      expect(text, name).not.toContain('three perspectives');
    }
    expect(count(crossCuttingNodePrompt(ctx, [], [], 'T'), `"${keys[0]}": { "belief"`)).toBe(1);
  });

  it('offers every declared camp as the pov of a reflection edit', () => {
    const text = reflectionPrompt(ctx, 'L', keys[0], 'p', 'T', [], 'transcript', undefined, undefined, undefined, undefined, undefined, undefined, POVER_INFO['safetyist']);
    expect(text).toContain(`pov (${keys.join(' | ')} — normally your own)`);
  });
});

describe('a non-AI topic gets no AI wording (t/2754)', () => {
  const two = camps(TWO);
  const moderator = moderatorSelectionPrompt(two, 'transcript', ['a', 'b'], '', '', '');

  it.each([
    ['fact check', factCheckPrompt(two, 'claim', 'context', 'nodes', 'none')],
    ['clarification', clarificationPrompt(two, 'Should the harbour be dredged?')],
    ['situation clarification', situationClarificationPrompt(two, 'Dredging', 'context')],
    ['mid-debate gap', midDebateGapPrompt(two, 'Dredging', 't', 's', ['a'])],
    ['evaluation', synthEvaluatePrompt(two, 'Dredging', 'd', 'm')],
    ['inquiry', inquirySynthesisPrompt(two, 'q', 't', 'an', 'g')],
    ['moderator', moderator],
    ['shared instructions', allInstructions(two)],
    ['quality check', draftQualityCheckPrompt('s', undefined, 'Dredger', 'dredger', 'argumentation', 2, undefined, undefined, two)],
  ])('%s', (_name, text) => {
    expect(text).not.toMatch(/\bAGI\b|\bAI\b|GPT-4|AI[ -]policy|safe AI|'alignment'|three-way|All three|all three (camps|perspectives|debaters)/);
  });

  it('gives the moderator examples that hold for two camps', () => {
    expect(moderator).toContain('Two distinct uses');
  });

  it('keeps the AI wording of a research brief only when no other topic is passed', () => {
    const crux = { question: 'Will dredging raise flood risk?', type: 'empirical' } as unknown as Parameters<typeof buildResearchBrief>[0];
    const text = (result: ReturnType<typeof buildResearchBrief>): string => result.text;
    expect(text(buildResearchBrief(crux, two))).not.toContain('AI-policy');
  });
});
