// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Server-side assembly of InquiryPipelineDeps (t/3581). The inquiry job runner (t/3578)
// takes an injected pipeline function; this module builds the real one by wiring the
// shared runInquiryPipeline (t/3585) with the server's deps:
//
//   registry  → the model registry (ai-models.json), for deriveDebateConfig
//   embed     → aiBackends.computeEmbeddings (server ONNX, vector-identical to the corpus)
//   taxonomy  → GroundingTaxonomy, assembled from the existing per-pov corpus cache
//               (getAssembledCorpus — the same path /api/relevant-nodes uses; TL steer,
//               t/3581#4). NO second taxonomy loading path.
//   runDebate → runHeadlessDebate (t/3599 shared runner) closed over the server adapter +
//               a LoadedTaxonomy (the debate engine's taxonomy shape, distinct from
//               GroundingTaxonomy), memoized (immutable main-branch data).
//   adapter   → a generateText adapter over the server's key-managed provider path
//               (mirrors createWebOpEdAdapter).
//
// The route (routes/inquiry.ts) is the single production wiring: it calls
// buildInquiryRunPipeline() and hands the result to startInquiryJob's runPipeline. Kept
// as one typed function per TL (t/3578#6).

import type { InquiryRequest, InquiryResult } from '../../../lib/inquiry/index.js';
import type { TopicContext } from '../../../lib/topic/context.js';
import { runInquiryPipeline, type InquiryPipelineDeps, type InquiryStage } from '../../../lib/debate/inquiryPipeline.js';
import type { GroundingTaxonomy } from '../../../lib/debate/inquiryGrounding.js';
import type { NodeEmbeddingMap } from '../../../lib/debate/relevanceSelection.js';
import { runHeadlessDebate } from '../../../lib/debate/headlessRunner.js';
import { docMetaMapFromSourcesIndex } from '../../../lib/debate/docTitlesFromSourcesIndex.js';
import { loadSourcesIndex } from './storage/sourcesIndexReader.js';
import { resolvePoverInfo } from '../../../lib/debate/soulDocLoader.js';
import { loadTopicTaxonomy, type TopicTaxonomy } from '../../../lib/debate/taxonomyLoader.js';   // t/2764: the AI topic in the topic shape, without naming the built-in context here (t/1969#9 point A)
import { getProjectRoot } from './config.js';
import type { AIAdapter, GenerateOptions } from '../../../lib/debate/aiAdapter.js';
import type { InquiryPipelineRunner, InquiryPipelineContext } from './inquiryJobs.js';
import { getAssembledCorpus } from './routes/corpusAssemblyCache.js';
import { getModelRegistry } from './ai/aiBackends.js';
import * as ai from './ai/aiBackends.js';
import { log } from './logger.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { saveDebateSession } from './storage/debateStore.js';

// The taxonomy files the grounding reads (what readTaxonomyFile/getAssembledCorpus key on): one per camp of the topic, in declared order,
// then the situations fallback file when the manifest declares one (the AI pack: cross-cutting). t/1969 S5: from the topic, not a camp literal.
// GroundingEnvelope.nodesByCamp is a PARTIAL record, so a file that is absent is skipped with a WARN (fallback-path logging) rather than
// failing the whole inquiry.
function groundingPovFiles(topic: TopicContext): string[] {
  const fallback = topic.manifest.situations.fallbackFile;
  return [...topic.camps.map((c) => c.fileStem), ...(fallback === undefined ? [] : [fallback.endsWith('.json') ? fallback.slice(0, -5) : fallback])];
}

/**
 * Assemble the grounding taxonomy by merging the per-pov corpus (getAssembledCorpus is per-pov —
 * it reads readTaxonomyFile(pov)). `situationNodes` are pov-independent (read from the shared
 * `situations` file), so they are taken once; `povNodes` and `nodeEmbeddings` are merged across camps.
 */
async function buildGroundingTaxonomy(topic: TopicContext): Promise<GroundingTaxonomy> {
  const povNodes: GroundingTaxonomy['povNodes'] = [];
  const nodeEmbeddings: NodeEmbeddingMap = {};
  let situationNodes: GroundingTaxonomy['situationNodes'] = [];
  let anyCampLoaded = false;

  for (const povFile of groundingPovFiles(topic)) {
    try {
      const corpus = await getAssembledCorpus(povFile);
      povNodes.push(...corpus.povNodes);
      Object.assign(nodeEmbeddings, corpus.nodeEmbeddings);
      if (situationNodes.length === 0) situationNodes = corpus.situationNodes;
      anyCampLoaded = true;
    } catch (err) {
      // A missing/unreadable pov file degrades to skipping that camp's nodes — the envelope is
      // partial over camps by design. WARN so the degradation is visible (root AGENTS.md).
      log.server.warn({ err, povFile, cause: 'inquiry-grounding-camp-unreadable' },
        `Skipping camp '${povFile}' in grounding taxonomy — corpus unreadable (t/3581)`);
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'inquiry', level: 'warn',
        message: `Grounding taxonomy: camp '${povFile}' corpus unreadable — skipped`,
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
    }
  }
  if (!anyCampLoaded) {
    // Every camp failed — the pipeline's ADR-001 grounding stage will produce an empty-but-valid
    // envelope from this, and buildGroundingEnvelope logs its own WARN. Surface it here too.
    log.server.warn({ cause: 'inquiry-grounding-empty' },
      'Grounding taxonomy is empty — no camp corpus could be read (t/3581)');
  }
  return { povNodes, situationNodes, nodeEmbeddings };
}

// LoadedTaxonomy (the DEBATE ENGINE's taxonomy shape — distinct from GroundingTaxonomy) is a
// synchronous full-taxonomy filesystem read. Main-branch taxonomy is immutable at runtime (same
// rationale as corpusAssemblyCache), so memoize it process-wide rather than re-reading per inquiry.
let _loadedTaxonomy: { taxonomy: TopicTaxonomy; topic: TopicContext } | null = null;   // t/2778: the taxonomy with the context it was loaded for
function getLoadedTaxonomy(): { taxonomy: TopicTaxonomy; topic: TopicContext } {
  if (_loadedTaxonomy === null) {
    _loadedTaxonomy = loadTopicTaxonomy(getProjectRoot());
    // t/4289/t/4290 AC3: embeddings.json is a precomputed deploy asset (corpusAssemblyCache.ts) —
    // whether it actually shipped non-empty in a given container image is an infra fact, not
    // something this process can assert, only report. hasEmbeddings also gates relevance scoring
    // (per the ticket), so a 0 here degrades the SAME way a missing computeQueryEmbedding did.
    const embeddingCount = Object.keys(_loadedTaxonomy.taxonomy.embeddings).length;
    if (embeddingCount === 0) {
      log.server.warn({ embeddingCount }, 'getLoadedTaxonomy: embeddings.json loaded with zero entries — relevance scoring will degrade (t/4289/t/4290)');
    } else {
      log.server.info({ embeddingCount }, 'getLoadedTaxonomy: taxonomy loaded');
    }
  }
  return _loadedTaxonomy;
}

/** The server inquiry AIAdapter — generateText over the key-managed, fallback-chained provider path,
 *  so the container never holds a raw key (mirrors createWebOpEdAdapter). native fact-check search
 *  (ExtendedAIAdapter) is not wired for v1.
 *  t/4289/t/4290: computeQueryEmbedding was missing, so every inquiry run fell back to lexical
 *  relevance (taxonomyContext.ts), skipped claim attribution, and skipped turn embeddings for
 *  convergence — all three gate on this adapter member being present, not just generateText. Wired
 *  to the same cached query-embedding path routes/relevantNodes.ts already uses (384-dim MiniLM).
 *  Errors are NOT swallowed here — the engine already catches and falls back with a WARN. */
function createInquiryAdapter(): AIAdapter {
  return {
    async generateText(prompt: string, model: string, options?: GenerateOptions): Promise<string> {
      const result = await ai.generateText(prompt, model, undefined, options?.timeoutMs, undefined, {
        temperature: options?.temperature,
        signal: options?.signal,
        responseSchema: options?.responseSchema,
        maxTokens: options?.maxTokens,
      });
      return result.text;
    },
    async computeQueryEmbedding(text: string): Promise<{ vector: number[] }> {
      return { vector: await ai.computeQueryEmbedding(text) };
    },
    // t/561: the debate phases' batch embeds (opening frames, cross-respond paragraphs, narrative voicing). Without
    // this the engine loaded a second, main-thread ONNX session next to the worker's (t/520#21, #22). ai.computeEmbeddings
    // uses the worker when the offload is on, in bounded sub-batches (t/520), so the process keeps one session.
    async computeEmbeddings(texts: string[]): Promise<number[][]> {
      return (await ai.computeEmbeddings(texts, undefined, undefined, { requester: 'debate' })).vectors;
    },
    // t/3614: required AIAdapter member — host-loaded registry data (cached via getModelRegistry),
    // the same source buildInquiryRunPipeline uses for deps.registry below.
    registry: getModelRegistry(),
  };
}

/**
 * t/4338: persist the inquiry's underlying headless debate session so `result.debateId`
 * (stamped from `session.id`, t/3641) resolves to something — before this, `runHeadlessDebate`
 * never persisted anything, so "View raw run" (t/3617) 404'd for every inquiry answer ever
 * produced. CL + TL decision (t/4338#2/#3): persist, quota-exempt (an inquiry debate is an
 * implementation detail of answering the inquiry, not a user-initiated debate — counting it
 * against debate quota would be a cost-model change, PI-only), marked with its origin so it
 * can be told apart from interactive debates in listings/counts. `mustNotExist: true` (t/4331)
 * makes this a true create — a fresh `session.id`, one writer — and skips the "missing
 * expectedVersion" WARN that tracks un-migrated UPDATE callers, not legitimate creates.
 * `excludeFromQuota: true` (t/4331, CL review on #3511) is what actually makes this
 * quota-exempt: it stores under `inquiry-debate-<id>.json`, a prefix the quota count and
 * the debate listing both skip structurally — `mustNotExist` alone does not exempt a save
 * from the quota (that was CL's finding: the first pass used the plain `debate-<id>.json`
 * path, which the quota counts regardless of any other opt). `loadDebateSession` still
 * finds it via a fallback, so "View raw run" is unaffected.
 *
 * Never lets a save failure break the inquiry answer itself: the result is the user-facing
 * artifact, the debate is an audit copy. A failed save is logged (WARN + flight recorder) and
 * returns false, so the caller can drop the debate link: the job must not point at a session that
 * was never stored (t/476). Before t/476 the save ran inside runDebate and failed the same way: it
 * was logged, the inquiry continued, and the job still linked to the unstored debate.
 */
async function persistInquiryDebateSession(session: unknown, jobId: string): Promise<boolean> {
  const marked = { ...(session as object), origin: { mode: 'inquiry', inquiry_id: jobId } };
  try {
    await saveDebateSession(marked, 'inquiry', { mustNotExist: true, listedButExempt: true });
    return true;
  } catch (err) {
    log.server.warn({ err, jobId }, 'Failed to persist inquiry debate session — the job will not link to this debate (t/4338, t/476)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'inquiry', level: 'warn',
      message: `Failed to persist inquiry debate session for job ${jobId}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return false;
  }
}

/** Build the single injected pipeline runner the job store (t/3578) calls. Assembles the server deps
 *  and adapts runInquiryPipeline to the InquiryPipelineRunner signature (request + ctx → InquiryResult).
 *  `ctx.onStage` (job progress) is mapped onto the pipeline's InquiryStage sink. */
export function buildInquiryRunPipeline(topic: TopicContext): InquiryPipelineRunner {
  const adapter = createInquiryAdapter();
  return async (request: InquiryRequest, ctx: InquiryPipelineContext): Promise<InquiryResult> => {
    const taxonomy = await buildGroundingTaxonomy(topic);
    // t/476 (TL p/16#236): the job's debate link comes from result.debateId. If this run's save failed, the
    // result must not point at the unstored session, so the link is dropped (job.debateId becomes null).
    let debateSaveFailed = false;
    const deps: InquiryPipelineDeps = {
      registry: getModelRegistry(),
      taxonomy,
      camps: topic,
      embed: (texts: string[]) => ai.computeEmbeddings(texts, undefined, undefined, { requester: 'inquiry' }).then(r => r.vectors),
      // runHeadlessDebate takes the config (which already carries the question via deriveDebateConfig)
      // + the engine's LoadedTaxonomy; the pipeline's `question` arg is unused here.
      // t/4025: inject soulResolver so server inquiry debates record soul_provenance.
      // t/4917: relay the pipeline's raw onProgress to the engine. Dropping it left hosted Ask runs
      // with no debate events, so the poll sat at the 15% debate floor with no stage detail.
      // t/476 (t/284 item 5): the session is NOT saved here. It is saved by persistSession, after the pipeline
      // records the question relevance, so the stored session carries the relevance metric.
      // t/284 item 6: the question must be the debate's topic. deriveDebateConfig sets topic = request.question,
      // so a mismatch means the config was built from something else. Refuse before the debate spends anything.
      // t/492: a hosted server has no sources directory, so the engine cannot read document titles from disk.
      // The titles come from sources-index.json through the storage backend (loadSourcesIndex never throws; null
      // when the index is unusable, with a WARN). docMetaMapFromSourcesIndex(null) is undefined, and then the key
      // is left out, so the engine keeps its own lookup.
      runDebate: async (config, question, onProgress) => {
        if (config.topic !== question) {
          throw new ActionableError({
            goal: 'Run the inquiry debate on the question the user asked',
            problem: `debate topic "${config.topic}" does not match the inquiry question`,
            location: 'inquiryPipelineDeps.buildInquiryRunPipeline runDebate',
            nextSteps: ['Build the debate config with deriveDebateConfig(request) so topic = request.question'],
            httpStatus: 500,
            code: 'INQUIRY_TOPIC_MISMATCH',
          });
        }
        const docTitles = docMetaMapFromSourcesIndex(await loadSourcesIndex());
        const loaded = getLoadedTaxonomy();
        // t/2778 (PA ruling t/2778#11 b): the debate runs on the built-in AI topic's taxonomy, so a request for another topic is refused rather than
        // answered from the AI pack. /api/inquiry is a default-only route, so this guards a deployment whose default topic is not the AI topic.
        if (topic.id !== loaded.topic.id) {
          throw new ActionableError({
            goal: `Run the inquiry debate for topic "${topic.id}"`,
            problem: `the inquiry debate can only use the "${loaded.topic.id}" taxonomy, and this request is for "${topic.id}"`,
            location: 'inquiryPipelineDeps.buildInquiryRunPipeline runDebate',
            nextSteps: [`Serve inquiries only for the "${loaded.topic.id}" topic until the server reads each topic's own taxonomy (t/2779)`],
            httpStatus: 500,
            code: 'INQUIRY_TOPIC_NOT_SERVED',
          });
        }
        return runHeadlessDebate({ ...config, soulResolver: resolvePoverInfo, ...(docTitles ? { docTitles } : {}) }, adapter, loaded.taxonomy, loaded.topic, onProgress);
      },
      // t/476: called once by the pipeline, after relevance is recorded, with the same session object.
      persistSession: async (session) => { if (!(await persistInquiryDebateSession(session, ctx.jobId))) debateSaveFailed = true; }, // t/4338
      adapter,
      onStage: (stage: InquiryStage) => mapStage(stage, ctx),
      // The pipeline maps raw events to monotonic {fraction, detail} updates before calling this.
      onDebateProgress: ctx.onDebateProgress,
    };
    const result = await runInquiryPipeline(request, deps);
    return debateSaveFailed ? { ...result, debateId: undefined } : result;
  };
}

/** Map the pipeline's stage vocabulary onto the job store's progress stages. The job store
 *  (InquiryPipelineStage) uses grounding/debating/judging/synthesizing; the pipeline emits
 *  deriving/grounding/debating/projecting/synthesizing. Fold deriving→grounding and
 *  projecting→judging so the job's coarser progress bar advances sensibly. */
function mapStage(stage: InquiryStage, ctx: InquiryPipelineContext): void {
  switch (stage) {
    case 'deriving':
    case 'grounding': ctx.onStage('grounding'); return;
    case 'debating': ctx.onStage('debating'); return;
    case 'projecting': ctx.onStage('judging'); return;
    case 'synthesizing': ctx.onStage('synthesizing'); return;
    default: { const _x: never = stage; void _x; }
  }
}
