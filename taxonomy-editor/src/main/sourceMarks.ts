// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3303: which camp nodes of the served topic have no source, or only a cited one, for the desktop screens. The rule is
// lib/sourceIndex's (`nodeSourceState`, t/3206), never restated here; the same rules as server/routes/topicSourceMarks.ts.
// It never marks what it cannot tell.

import path from 'path';
import { indexDistinguishesCited, nodeSourceState } from '../../../lib/sourceIndex/nodeSourceLinks.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { assertTopicServed, servedTopic, topicLoadedAtStart } from './servedTopic.js';
import { dataFiles, getActiveTaxonomyDirPath, readTaxonomyFileFor } from './fileIO.js';
import type { SourceMarksAnswer } from './sourceMarksTypes.js';

type Marks = Extract<SourceMarksAnswer, { status: 'marks' }>;
type NodeFile = { nodes?: Array<{ id?: unknown; superseded_by?: unknown }> } | null;
type SourceIndexFile = { index?: Record<string, unknown> } | undefined;

/** The setting of the manifest read at start: the AI topic is served the built-in context, which does not carry its own manifest's modules. */
function markVisibility(): string {
  const loaded = topicLoadedAtStart();
  const manifest = loaded && 'topic' in loaded ? loaded.topic.manifest : servedTopic().ctx.manifest;
  return manifest.modules.unsourcedMark?.visibility ?? 'off';
}

function readSourceIndex(): SourceIndexFile {
  const file = path.join(getActiveTaxonomyDirPath(), 'source_index.json');
  if (!dataFiles.exists(file)) return undefined;
  return JSON.parse(dataFiles.read(file).toString('utf-8').replace(/^\uFEFF/, '')) as SourceIndexFile;
}

/** The builder writes every live node as a key, with an empty list when it has no source. A missing key means 'not in the index', never 'no source'. */
function addNode(marks: Marks, links: Record<string, unknown>, id: string): void {
  const own = Object.prototype.hasOwnProperty.call(links, id) ? links[id] : undefined;
  if (!Array.isArray(own)) { marks.nodesNotIndexed += 1; return; }
  const state = nodeSourceState(own);
  if (state === 'none') marks.noSourceNodeIds.push(id);
  else if (state === 'cited') marks.citedDocumentCounts[id] = own.length;
}

export function readSourceMarks(): SourceMarksAnswer {
  assertTopicServed();
  const visibility = markVisibility();
  if (visibility !== 'desktop' && visibility !== 'everywhere') return { status: 'off' };
  const index = readSourceIndex();
  if (!indexDistinguishesCited(index)) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'sourceMarks', level: 'warn',
      message: `Source marks: the source index (${index === undefined ? 'missing' : 'present'}) cannot tell a cited node from one with no source, so none are marked`,
    });
    console.warn('Source marks: the source index cannot tell a cited node from one with no source, so none are marked (t/3303)');
    return { status: 'cannot-tell' };
  }
  const links = index?.index ?? {};
  const marks: Marks = { status: 'marks', noSourceNodeIds: [], citedDocumentCounts: {}, nodesNotIndexed: 0 };
  const { ctx } = servedTopic();
  for (const camp of ctx.camps) {
    const file = readTaxonomyFileFor(ctx, camp.key) as NodeFile;
    for (const node of file?.nodes ?? []) {
      if (typeof node.id === 'string' && !node.superseded_by) addNode(marks, links, node.id);
    }
  }
  return marks;
}
