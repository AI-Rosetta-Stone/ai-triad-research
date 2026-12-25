// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3303: the desktop's source marks: off, cannot-tell, and the three states of a node plus the nodes the index does not hold.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  visibility: 'desktop' as string | undefined,
  index: undefined as unknown,
  camps: {} as Record<string, unknown>,
  refused: false,
}));

vi.mock('../servedTopic.js', () => ({
  assertTopicServed: () => { if (h.refused) throw new Error('refused'); },
  topicLoadedAtStart: () => ({ topic: { manifest: { modules: h.visibility ? { unsourcedMark: { visibility: h.visibility } } : {} } } }),
  servedTopic: () => ({ ctx: { camps: Object.keys(h.camps).map((key) => ({ key })), manifest: { modules: {} } } }),
}));
vi.mock('../fileIO.js', () => ({
  getActiveTaxonomyDirPath: () => '/topic/taxonomy',
  readTaxonomyFileFor: (_ctx: unknown, key: string) => h.camps[key],
  dataFiles: { exists: () => h.index !== undefined, read: () => Buffer.from(`\uFEFF${JSON.stringify(h.index)}`) },
}));

import { readSourceMarks } from '../sourceMarks.js';

const index = {
  totals: { byLinkSource: { citation: 2 } },
  index: {
    none: [],
    cited: [{ link_source: 'citation' }, { link_source: 'citation' }],
    backed: [{ link_source: 'citation' }, { link_source: 'key_point' }],
    old: [],
  },
};
const node = (id: string, extra: object = {}): object => ({ id, ...extra });

beforeEach(() => {
  h.visibility = 'desktop';
  h.refused = false;
  h.index = index;
  h.camps = {
    a: { nodes: [node('none'), node('cited'), node('backed'), node('added-since')] },
    b: { nodes: [node('old', { superseded_by: 'none' }), node('gone', { superseded_by: 'none' })] },
  };
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('readSourceMarks (t/3303)', () => {
  it.each(['desktop', 'everywhere'])('marks by state when the setting is %s', (visibility) => {
    h.visibility = visibility;
    expect(readSourceMarks()).toEqual({ status: 'marks', noSourceNodeIds: ['none'], citedDocumentCounts: { cited: 2 }, nodesNotIndexed: 1 });
  });

  it.each(['off', undefined])('is off when the setting is %s', (visibility) => {
    h.visibility = visibility;
    expect(readSourceMarks()).toEqual({ status: 'off' });
  });

  it.each([['missing', undefined], ['built before citation links', { totals: { byLinkSource: {} }, index: { none: [] } }]])(
    'cannot tell from an index that is %s', (_name, value) => {
      h.index = value;
      expect(readSourceMarks()).toEqual({ status: 'cannot-tell' });
    });

  it('reads nothing for a refused topic', () => {
    h.refused = true;
    expect(() => readSourceMarks()).toThrow('refused');
  });
});
