// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4002: what a draft test's debate saves of the start form's choices.

import { describe, expect, it } from 'vitest';
import { savedChoices } from './newDebateOptions';

const form = {
  debateTitle: 'My bill', background: 'For a council.', evaluatorModel: 'judge', confrontationRounds: 2, argumentationRounds: 4,
  concludingRounds: 1, stepMode: true, excludeGreatestHits: true, narrativeVoicing: true, stageModels: { brief: 'm', plan: '', cite: '' },
};

describe('savedChoices', () => {
  it('keeps what a draft run reads and nothing of the format, depth or audience', () => {
    const chosen = savedChoices(true, 'socratic', 'industry_leaders', form);
    expect(chosen.protocolId).toBeUndefined();
    expect(chosen.options).toEqual({ title: 'My bill', background: 'For a council.', excludeGreatestHits: true });
  });

  it('keeps the seats chosen on the form, which decide who reads', () => {
    const seatTags = { accelerationist: { pov_tag: 'made-up-tag', tag_mode: 'prioritize' as const } };
    expect(savedChoices(true, 'structured', 'general_public', { ...form, seatTags }).options.seatTags).toEqual(seatTags);
  });

  it('leaves the other uses as they were', () => {
    const chosen = savedChoices(false, 'socratic', 'industry_leaders', form);
    expect(chosen).toMatchObject({ protocolId: 'socratic', audience: 'industry_leaders', options: { stepMode: true, excludeGreatestHits: true } });
  });
});
