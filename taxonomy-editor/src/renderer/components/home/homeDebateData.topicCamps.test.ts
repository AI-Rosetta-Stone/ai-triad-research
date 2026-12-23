// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA t/2778#33, Q5 option 3): the home synthesis maps a community debate with the document topic's camps, so a non-AI topic's
// debate (pack-b, orchard-trade: grower, broker, critic) keeps its debaters, with the pack's labels; loadHomeDebate passes them through.

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('@bridge', () => ({ api: { loadCommunityDebateSession: h.load } }));

import { createTopicContext, parseTopicManifest } from '@lib/topic/browser';
import { toHomeDebate, loadHomeDebate } from './homeDebateData';

const packDir = resolve(__dirname, '../../../../../lib/topic/__fixtures__/two-pack/pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(resolve(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const raw = (active_povers: string[]) => ({
  title: 'Tariffs?', active_povers,
  transcript: [{ id: 'e1', type: 'concluding', metadata: { synthesis: { areas_of_disagreement: [{ point: 'Do tariffs help?' }] } } }],
});

describe('toHomeDebate with the topic camps (t/2778)', () => {
  it('orchard-trade: the pack debaters are kept, with the pack labels', () => {
    expect(toHomeDebate('x', raw(['grower', 'broker']), orchard)?.synthesis?.debaters).toEqual([{ id: 'grower', label: 'Grower' }, { id: 'broker', label: 'Broker' }]);
  });

  it('loadHomeDebate passes the camps through', async () => {
    h.load.mockResolvedValue(raw(['critic']));
    expect((await loadHomeDebate('x', orchard))?.synthesis?.debaters).toEqual([{ id: 'critic', label: 'Critic' }]);
  });
});
