// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3127: on a topic with other camps, the situation debate panel offers that topic's seats and no AI camp.

import { describe, it, expect, afterEach } from 'vitest';
import { screen, cleanup } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { SituationDebatePanel } from './SituationDebatePanel';

const SEATS = ['builder', 'steward', 'witness'];

function otherTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Array<{ key: string; label: string; prefix: string; taxonomyFile: string }> };
  manifest.id = 'tidal-power';
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: SEATS[i], label: SEATS[i][0].toUpperCase() + SEATS[i].slice(1), prefix: ['bld', 'stw', 'wit'][i], taxonomyFile: `${SEATS[i]}.json` }));
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

describe('situation debate panel on another topic (t/3127)', () => {
  afterEach(cleanup);

  it('seats the topic\'s camps', () => {
    const node = { id: 'sit-001', label: 'A situation', description: 'd', interpretations: {}, linked_nodes: [], conflict_ids: [] } as never;
    renderWithTopic(<SituationDebatePanel node={node} />, otherTopic());
    for (const label of ['Builder', 'Steward', 'Witness']) expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText(/Accelerationist|Safetyist|Skeptic/)).toBeNull();
  });
});
