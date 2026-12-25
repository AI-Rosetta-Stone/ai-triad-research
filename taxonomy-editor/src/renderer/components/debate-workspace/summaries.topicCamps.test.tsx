// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3350: the debate screen's summaries, prompts and camp tags use the open topic's camps. Fixture pack-b (orchard-trade): grower,
// broker, critic. The AI-topic side of each is pinned by the existing tests.

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { screen } from '@testing-library/react';
import { createTopicContext, parseTopicManifest, BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';

vi.mock('@bridge', () => ({ api: {} }));

const { extractCampChips } = await import('./SynthesisSections');
const { allCampsChip, campsShown, commonGroundIntro, concededLabel } = await import('./commonGroundPoints');
const { buildSelectionExplainPrompt, nodeIdToTab } = await import('./utils');
const { anLabel } = await import('./anLabel');
const { pairAriaLabel } = await import('./StatementHowClaims');
const { whyNodeCardModel } = await import('./whyNodeCard');
const { PerspectiveChip } = await import('./PerspectiveCard');
const { dimensionTooltips, DIMENSION_TOOLTIPS } = await import('./TopicCritique/constants');

const packDir = resolve(__dirname, '../../../../../lib/topic/__fixtures__/two-pack/pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(resolve(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });
const camps = orchard.camps;
const labels = camps.map(c => c.label);

describe('debate summaries on another topic (t/3350)', () => {
  it('concluding bullets: the camp chips are read from the topic camp names', () => {
    const r = extractCampChips('Prices should be posted (Critic, Grower)', camps);
    expect(r.text).toBe('Prices should be posted');
    expect(r.camps.map(c => c.key)).toEqual(['grower', 'critic']);
    expect(extractCampChips('x (Skeptic)', camps)).toEqual({ text: 'x (Skeptic)', camps: [] });
  });

  it('common ground: "all" counts the topic camps, and names are its labels', () => {
    expect(campsShown({ povers: ['grower', 'broker'] }, 2).kind).toBe('all');
    expect(allCampsChip(2)).toBe('Both camps');
    expect(commonGroundIntro([{ povers: ['grower', 'broker'] } as never], 2)).toBe('Points both camps accept.');
    expect(concededLabel('critic and grower', camps)).toBe('Conceded by Critic and Grower');
  });

  it('the Explain prompt names the topic debaters', () => {
    expect(buildSelectionExplainPrompt('x', labels)).toContain('between the Grower, the Broker, and the Critic:');
    expect(buildSelectionExplainPrompt('x', BUILTIN_AI_CONTEXT.camps.map(c => c.label))).toContain('between the Accelerationist, the Safetyist, and the Skeptic:');
  });

  it('claim ids, cards and node colours use the topic prefixes', () => {
    expect(anLabel('AN-4', 'grower', camps)).toBe('GRW-AN-4');
    expect(pairAriaLabel({ id: 'AN-4', text: '', kind: 'attacks', speaker: 'broker' }, camps)).toBe('Attacked by Broker, BRK-AN-4');
    expect(nodeIdToTab('crt-beliefs-001', orchard)).toEqual({ tab: 'critic', colorVar: expect.stringContaining('crt') });
    const m = whyNodeCardModel('grw-beliefs-001', { type: 'pov', pov: 'grower', node: { id: 'grw-beliefs-001', label: 'L', category: 'Beliefs', description: 'D' } } as never, camps);
    expect([m.camp, m.taxonomyPath]).toEqual(['grw', '/taxonomy/grw?node=grw-beliefs-001']);
  });

  it('a camp chip is a plain tag: the perspective profiles belong to the AI topic', () => {
    renderWithTopic(<PerspectiveChip camp={'grower' as never}>Grower</PerspectiveChip>, orchard);
    expect(screen.getByText('Grower')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('topic critique help names the topic camps and drops the AI examples', () => {
    const t = dimensionTooltips(labels, false);
    expect(t.crux_density).toContain('(Grower, Broker, Critic)');
    expect(Object.values(t).join(' ')).not.toMatch(/\bAI\b|accelerationist/);
    expect(dimensionTooltips(labels, true)).toBe(DIMENSION_TOOLTIPS);
  });
});
