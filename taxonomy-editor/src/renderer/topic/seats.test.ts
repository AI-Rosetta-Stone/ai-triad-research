// t/3126: the one seat list. AI topic: exactly AI_POVERS and POVER_INFO; another topic: its own camps, and nothing of the AI topic's.

import { describe, it, expect } from 'vitest';
import { AI_POVERS, POVER_INFO } from '@lib/debate/types';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { seatKeys, topicSeats } from './seats';

/** The same manifest with other camps. */
function otherTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Array<{ key: string; label: string; prefix: string; taxonomyFile: string }> };
  manifest.id = 'tidal-power';
  manifest.camps = manifest.camps.map((c, i) => {
    const key = ['builder', 'steward', 'witness'][i];
    return { ...c, key, label: key[0].toUpperCase() + key.slice(1), prefix: ['bld', 'stw', 'wit'][i], taxonomyFile: `${key}.json` };
  });
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

describe('topic seats', () => {
  it('keeps the AI topic\'s seats, order, labels and colours', () => {
    expect(seatKeys(BUILTIN_AI_CONTEXT)).toEqual([...AI_POVERS]);
    expect(topicSeats(BUILTIN_AI_CONTEXT).map(s => [s.key, s.label, s.color]))
      .toEqual(AI_POVERS.map(k => [k, POVER_INFO[k].label, POVER_INFO[k].color]));
  });

  it('gives another topic only its own camps', () => {
    const seats = topicSeats(otherTopic());
    expect(seats.map(s => s.key)).toEqual(['builder', 'steward', 'witness']);
    expect(seats.map(s => s.label)).toEqual(['Builder', 'Steward', 'Witness']);
    expect(JSON.stringify(seats)).not.toMatch(/accelerationist|safetyist|skeptic|color-(acc|saf|skp)\)/i);
  });
});
