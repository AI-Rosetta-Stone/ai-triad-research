// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2735 (PA ruling t/2735#2): the embeddings corpus POST /api/embeddings/compute resolves node ids against, per topic. The DEFAULT topic keeps today's process-wide corpus (loaded and
// warmed in ai/aiBackends.embeddings.ts, unchanged); another topic's ids resolve ONLY against ITS OWN `embeddings.json`, read through its own backend (ServerStorage's readEmbeddingsFileFor),
// loaded on that topic's first compute and cached per topic. It never answers from the default corpus and never sets a process-wide status.
//  - no readable file, or an envelope for another `model` or `dimension` than the server's encoder (all-MiniLM-L6-v2, 384): treated as absent, ONE WARN per load, and every id is a miss, so the
//    vectors are computed from the texts (the stored vectors of another space would rank wrongly with no error);
//  - a read that FAILS (a transient backend error, an unparsable file) is thrown, so the request answers its status and a retry can work; it is never cached, and it is NOT turned into a
//    recompute of the whole pack on the shared worker (PA t/2735#2: embedding load has taken the site down before);
//  - the cache holds at most a few corpora (they are large) for a long ttl, and concurrent first requests share one load.

import type { EmbeddingsFile } from '../../../../lib/electron-shared/embeddingIO.js';
import { log } from '../logger.js';
import { readEmbeddingsFileFor } from '../storage/topicPackFileReaders.js';
import type { TopicReadScope } from '../storage/topicPackReaders.js';
import type { ServerCtx } from './context.js';
import { topicReaders } from './topicReaders.js';
import { createTopicEvidenceIndexCache, type TopicEvidenceIndexCache } from './topicEvidenceIndexCache.js';

/** The server's encoder space: the stored vectors must be in it for an id lookup to mean anything. */
export const ENCODER_MODEL = 'all-MiniLM-L6-v2';
export const ENCODER_DIMENSION = 384;

async function loadCorpus(scope: TopicReadScope): Promise<EmbeddingsFile | null> {
  const topicId = scope.ctx.id;
  const raw = await readEmbeddingsFileFor(scope) as Partial<EmbeddingsFile> | null;
  if (raw === null) {
    log.server.warn({ component: 'topic-embeddings', topic: topicId }, 'the topic has no embeddings.json: every id is a miss and the vectors are computed from the texts (t/2735)');
    return null;
  }
  const nodes = raw.nodes;
  if (typeof raw.model !== 'string' || !raw.model.includes(ENCODER_MODEL) || raw.dimension !== ENCODER_DIMENSION || nodes === null || typeof nodes !== 'object') {
    log.server.warn({ component: 'topic-embeddings', topic: topicId, model: String(raw.model).slice(0, 60), dimension: raw.dimension }, 'the topic embeddings.json is not in the encoder space (or has no nodes): treated as absent, vectors are computed from the texts (t/2735)');
    return null;
  }
  return raw as EmbeddingsFile;
}

export interface TopicEmbeddingsCorpora { get(scope: TopicReadScope): Promise<EmbeddingsFile | null> }
export function createTopicEmbeddingsCorpora(opts: { cache?: TopicEvidenceIndexCache } = {}): TopicEmbeddingsCorpora {
  const cache = opts.cache ?? createTopicEvidenceIndexCache({ ttlMs: 30 * 60_000, maxTopics: 4 });
  return { get: async (scope) => await cache.get(scope.ctx.id, () => loadCorpus(scope)) as EmbeddingsFile | null };
}

/** What a compute request needs from the corpus choice: the `corpus` option for ai.computeEmbeddings (absent = the process-wide corpus) and the node count the answer reports (null = the process-wide count). */
export interface RequestCorpus { corpusOpt: { corpus?: EmbeddingsFile | null }; nodeCount: number | null }

export async function resolveRequestCorpus(ctx: ServerCtx, corpora: TopicEmbeddingsCorpora): Promise<RequestCorpus> {
  const { isDefault, scopeOf } = topicReaders(ctx);
  const topic = await ctx.topic.forRequest(); // the request topic, once
  if (isDefault(topic)) return { corpusOpt: {}, nodeCount: null };
  const corpus = await corpora.get(await scopeOf(topic));
  return { corpusOpt: { corpus }, nodeCount: corpus ? Object.keys(corpus.nodes).length : 0 };
}
