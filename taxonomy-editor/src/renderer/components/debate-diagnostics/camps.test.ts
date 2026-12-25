// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3351: the diagnostics screens' camp facts. The AI topic reads as before; another topic gets its own camps and nothing of the AI topic's.

import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { campFacts } from './camps';

function otherTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Array<{ key: string; label: string; prefix: string; taxonomyFile: string }> };
  manifest.id = 'tidal-power';
  manifest.camps = manifest.camps.map((c, i) => {
    const key = ['builder', 'steward', 'witness'][i];
    return { ...c, key, label: key[0].toUpperCase() + key.slice(1), prefix: ['bld', 'stw', 'wit'][i], taxonomyFile: `${key}.json` };
  });
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

describe('camp facts, AI topic', () => {
  const camps = campFacts(BUILTIN_AI_CONTEXT);

  it('keeps the camp names, colours and order', () => {
    expect(camps.keys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(camps.name('safetyist')).toBe('Safetyist');
    expect(camps.colors.skeptic).toBe('var(--color-skp)');
    expect(camps.color('nobody', '#888')).toBe('#888');
    expect(camps.ownSeats).toBeUndefined();
  });

  it('colours and places a node id by its prefix', () => {
    expect(['acc-beliefs-001', 'saf-desires-010', 'skp-intentions-003', 'sit-042'].map(camps.nodeColor))
      .toEqual(['var(--color-acc)', 'var(--color-saf)', 'var(--color-skp)', 'var(--color-sit)']);
    expect(['pol-001', '', 'xacc-beliefs-001'].map(camps.nodeColor)).toEqual(Array(3).fill('var(--text-muted)'));
    expect(['acc-beliefs-001', 'sit-042', 'cc-001', 'pol-001'].map(camps.nodeCamp)).toEqual(['accelerationist', 'situations', 'situations', '']);
  });

  it('names speakers that are not camps', () => {
    expect(camps.speakerLabel('user')).toBe('User');
    expect(camps.panelSpeakerLabel('user')).toBe('You');
    expect(camps.panelSpeakerLabel('document')).toBe('Document');
    expect(camps.speakerLabel('system')).toBe('Moderator');
  });

  it('swaps the persona ids for camp names', () => {
    expect(camps.humanize("sentinel's point")).toBe("Safetyist's point");
  });
});

describe('camp facts, another topic', () => {
  const camps = campFacts(otherTopic());

  it('reads only its own camps', () => {
    expect(camps.keys).toEqual(['builder', 'steward', 'witness']);
    expect(camps.speakerLabel('steward')).toBe('Steward');
    expect(camps.panelSpeakerLabel('witness')).toBe('Witness');
    expect(camps.colors.builder).toBe('var(--color-bld)');
    expect(camps.nodeColor('stw-beliefs-001')).toBe('var(--color-stw)');
    expect(camps.nodeCamp('wit-desires-001')).toBe('witness');
    expect(camps.nodeCamp('acc-beliefs-001')).toBe('');
    expect(JSON.stringify([camps.seats, camps.colors])).not.toMatch(/accelerationist|safetyist|skeptic|color-(acc|saf|skp)\)/i);
  });

  it('leaves its text alone: the persona ids belong to the AI topic', () => {
    expect(camps.humanize('a sentinel value')).toBe('a sentinel value');
  });
});
