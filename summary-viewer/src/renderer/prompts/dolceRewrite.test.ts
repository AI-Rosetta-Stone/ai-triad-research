// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2762: the DOLCE rewrite prompt the AI topic sends must not change (t/2740 rule 1: no character of any
// prompt rendered for the AI topic changes). The prompt moved out of KeyPointsPane into this pure builder so
// that a node-environment test can pin it; these tests pin the AI topic's text byte for byte, and pin that a
// topic that declares no camp for the rewrite gets no camp line at all.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createTopicContext, parseTopicManifest } from '@lib/topic/browser';
import { skepticRolePov } from '../topic/campViews';
import { buildDolceRewritePrompt } from './dolceRewrite';

const AI_BASE = { desc: 'The description', label: 'My Label', category: 'Beliefs', isSituation: false };
const FIXTURE_PACK = path.resolve(__dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-a');

describe('buildDolceRewritePrompt: the AI topic prompt is unchanged', () => {
  it('renders the prompt the app sent before t/2762, byte for byte, with the camp POV', () => {
    const expected = [
      'Rewrite this taxonomy node description into DOLCE genus-differentia format.',
      '',
      'CURRENT DESCRIPTION:',
      `"${AI_BASE.desc}"`,
      '',
      `LABEL: "${AI_BASE.label}"`,
      `CATEGORY: ${AI_BASE.category}`,
      'POV: skeptic',
      '',
      'REQUIRED FORMAT — exactly 3 parts:',
      'Line 1: "A Belief within skeptic discourse that [ONE distinguishing concept]."',
      'Line 2: "Encompasses: [3-5 concrete sub-themes as comma-separated list]."',
      'Line 3: "Excludes: [2-3 neighboring concepts this node is NOT about]."',
      '',
      'RULES:',
      '- The differentia states WHAT the position IS, not WHY it is correct',
      '- No causal connectors: do NOT use "rendering", "thereby", "thus", "therefore"',
      '- Encompasses items should be at the same abstraction level',
      '- Excludes items should be named neutrally without editorial',
      '',
      'Return ONLY the rewritten description text (no JSON, no markdown, no explanation).',
    ].join('\n');
    expect(buildDolceRewritePrompt({ ...AI_BASE, pov: 'skeptic' })).toBe(expected);
  });

  it('singularises the category for a camp genus line, as it did before', () => {
    const prompt = buildDolceRewritePrompt({ ...AI_BASE, category: 'Desires', pov: 'skeptic' });
    expect(prompt).toContain('Line 1: "A Desire within skeptic discourse that [ONE distinguishing concept]."');
  });

  it('names no AI camp when the topic declares no camp for the rewrite', () => {
    const prompt = buildDolceRewritePrompt({ ...AI_BASE });
    expect(prompt).not.toContain('POV:');
    expect(prompt).not.toMatch(/accelerationist|safetyist|skeptic/i);
    expect(prompt).toContain('Line 1: "A Belief that [ONE distinguishing concept]."');
  });

  it('keeps the situation genus line for a situation, with or without a camp', () => {
    expect(buildDolceRewritePrompt({ ...AI_BASE, isSituation: true, pov: 'skeptic' }))
      .toContain('Line 1: "A situation that [ONE distinguishing concept]."');
    expect(buildDolceRewritePrompt({ ...AI_BASE, isSituation: true }))
      .toContain('Line 1: "A situation that [ONE distinguishing concept]."');
  });
});

// ── A topic whose camps are not the AI camps (the done-when for t/2762) ───────────

describe('buildDolceRewritePrompt: a topic whose camps are not the AI camps', () => {
  it("the rewrite prompt names the topic's own camp and no AI camp", () => {
    const ctx = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(FIXTURE_PACK, 'topic.json'), 'utf-8')), 'two-pack/pack-a'), { packRoot: FIXTURE_PACK });
    const prompt = buildDolceRewritePrompt({ ...AI_BASE, pov: skepticRolePov(ctx) });
    expect(prompt).toContain('POV: witness');
    expect(prompt).toContain('Line 1: "A Belief within witness discourse that [ONE distinguishing concept]."');
    expect(prompt).not.toMatch(/accelerationist|safetyist|skeptic/i);
  });
});