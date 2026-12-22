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

import type http from 'node:http';
import type { EmbeddingsFile } from '../../../../lib/electron-shared/embeddingIO.js';
import { error, statusForError } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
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
  // The node map has no prototype: an id such as `constructor` or `__proto__` is a miss, never an inherited "hit" (Security p/93#644).
  return { ...raw, nodes: Object.assign(Object.create(null) as EmbeddingsFile['nodes'], nodes) } as EmbeddingsFile;
}

/** How long a FAILED read is remembered per topic (Security p/93#644): a present-but-unparsable embeddings.json must not make every request re-read and re-parse the large file. */
export const FAILED_LOAD_MEMORY_MS = 45_000;

export interface TopicEmbeddingsCorpora { get(scope: TopicReadScope): Promise<EmbeddingsFile | null> }
export function createTopicEmbeddingsCorpora(opts: { cache?: TopicEvidenceIndexCache; now?: () => number } = {}): TopicEmbeddingsCorpora {
  const cache = opts.cache ?? createTopicEvidenceIndexCache({ ttlMs: 30 * 60_000, maxTopics: 4 });
  const now = opts.now ?? Date.now;
  const failures = new Map<string, { at: number; err: unknown }>(); // one entry per topic id: a failure is remembered briefly, so the next requests answer it without a read
  return {
    get: async (scope) => {
      const id = scope.ctx.id;
      const failed = failures.get(id);
      if (failed && now() - failed.at < FAILED_LOAD_MEMORY_MS) throw failed.err;
      try {
        failures.delete(id);
        return await cache.get(id, () => loadCorpus(scope)) as EmbeddingsFile | null;
      } catch (err) {
        failures.set(id, { at: now(), err });
        log.server.warn({ component: 'topic-embeddings', topic: id, err: String(err).slice(0, 200) }, 'the topic embeddings.json could not be read; the failure is remembered for a short while (t/2735)');
        throw err;
      }
    },
  };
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

/** The compute handler's corpus step: the request corpus, or null when the corpus could not be read and the answer is already written (the read's own status, a fixed message, no backend text; Quality p/17#476). */
export async function resolveRequestCorpusOrRefuse(ctx: ServerCtx, corpora: TopicEmbeddingsCorpora, res: http.ServerResponse): Promise<RequestCorpus | null> {
  try {
    return await resolveRequestCorpus(ctx, corpora);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to read the topic embeddings corpus', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    error(res, 'The embeddings of this topic could not be read', statusForError(err), err);
    return null;
  }
}
