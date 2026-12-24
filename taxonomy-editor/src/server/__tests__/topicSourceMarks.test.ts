// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3154: which nodes GET /api/topic/source-marks names as having no source, and when it names none.
import { describe, it, expect, beforeEach } from 'vitest';
import type { TopicContext } from '../../../../lib/topic/context.js';
import type { ServerCtx } from '../routes/context.js';
import { sourceMarksAnswer, clearSourceMarksCacheForTests, SOURCE_MARKS_CACHE_TTL_MS } from '../routes/topicSourceMarks.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const plain = nonAiTopicContext();
const withMark = (visibility: string): TopicContext => ({ ...plain, manifest: { ...plain.manifest, modules: { ...plain.manifest.modules, unsourcedMark: { visibility } } } }) as TopicContext;
const knowsCitations = { totals: { byLinkSource: { key_point: 1, citation: 1 } } };
const INDEX = { ...knowsCitations, index: { 'utl-beliefs-001': [{ link_source: 'key_point' }], 'utl-beliefs-002': [{ link_source: 'citation' }], 'utl-beliefs-003': [{ link_source: 'a-later-kind' }], 'utl-beliefs-004': [] } };
const NODES = ['001', '002', '003', '004', '005'].map((n) => ({ id: `utl-beliefs-${n}` }));

let reads: string[] = [];
function ctxWith(index: unknown, fail = false): ServerCtx {
  const readFile = async (p: string): Promise<string | null> => {
    reads.push(p);
    if (fail) throw new Error('backend down');
    if (p.endsWith('source_index.json')) return index === null ? null : JSON.stringify(index);
    return JSON.stringify({ nodes: p.endsWith('utilities.json') ? NODES : [] });
  };
  return { defaultTopicId: 'some-other-default', topicBackends: { get: async () => ({ backend: { readFile } }) } } as unknown as ServerCtx;
}

beforeEach(() => { reads = []; clearSourceMarksCacheForTests(); });

describe('source marks (t/3154)', () => {
  it('marks only nodes with no link at all: a cited node and an unknown link kind are not marked', async () => {
    expect(await sourceMarksAnswer(ctxWith(INDEX), withMark('everywhere'))).toEqual({ status: 'marks', noSourceNodeIds: ['utl-beliefs-004', 'utl-beliefs-005'], indexBuiltAt: null });
  });

  it.each([['off'], ['desktop']])("a setting of '%s' answers off and reads nothing", async (visibility) => {
    expect(await sourceMarksAnswer(ctxWith(INDEX), withMark(visibility))).toEqual({ status: 'off' });
    expect(reads).toEqual([]);
  });

  it('a pack with no setting answers off', async () => {
    expect(await sourceMarksAnswer(ctxWith(INDEX), plain)).toEqual({ status: 'off' });
  });

  it.each([['built before citation links', { totals: { byLinkSource: { key_point: 1 } }, index: {} }], ['absent', null]])('an index %s answers cannot-tell, marking nothing', async (_name, index) => {
    expect(await sourceMarksAnswer(ctxWith(index), withMark('everywhere'))).toEqual({ status: 'cannot-tell' });
  });

  it('caches an answer for the TTL, and never a failure', async () => {
    await expect(sourceMarksAnswer(ctxWith(INDEX, true), withMark('everywhere'), () => 0)).rejects.toThrow();
    await sourceMarksAnswer(ctxWith(INDEX), withMark('everywhere'), () => 0);
    const after = reads.length;
    await sourceMarksAnswer(ctxWith(INDEX), withMark('everywhere'), () => SOURCE_MARKS_CACHE_TTL_MS - 1);
    expect(reads.length).toBe(after);
    await sourceMarksAnswer(ctxWith(INDEX), withMark('everywhere'), () => SOURCE_MARKS_CACHE_TTL_MS);
    expect(reads.length).toBeGreaterThan(after);
  });
});
