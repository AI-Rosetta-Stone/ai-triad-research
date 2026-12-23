// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2757: the strength timeline's legend and line colours follow the topic's camps, not the AI topic's three.

import { describe, it, expect, vi } from 'vitest';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../../topic/testing';

vi.mock('../../../hooks/useFeatureFlags', () => ({ useFlag: () => true }));

import { StrengthTimeline } from './OverviewView';

const twoCamps = () => {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'two-camp' };
  manifest.camps = ['skeptic', 'safetyist'].map(k => manifest.camps.find(c => c.key === k)!);
  return createTopicContext(manifest, { packRoot: '<test>' });
};

describe('StrengthTimeline on a two-camp topic (t/2757)', () => {
  it('lists only that topic camps in its legend, each in its own colour', () => {
    const { container } = renderWithTopic(
      <StrengthTimeline timeline={[{ turn: 0, strengths: { c1: 0.5 } }] as never} nodes={[]} />, twoCamps());
    const swatches = [...container.querySelectorAll<HTMLElement>('.ovw-legend-swatch')];
    expect(swatches.map(s => s.style.background)).toEqual(['var(--color-skp)', 'var(--color-saf)']);
  });
});
