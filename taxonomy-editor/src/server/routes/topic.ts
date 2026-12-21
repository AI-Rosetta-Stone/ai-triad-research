// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2603 (t/2170 step B, TL ruling t/2603#3): GET /api/topic answers the REQUEST topic's manifest, so a page under another topic's address can build its own topic context
// (the pilot's browser pass, t/2604, t/2587). The context is `ctx.topic.forRequest()`: the request's topic, never the default's; a topic whose manifest cannot be loaded answers the
// resolver's fixed 503, never the built-in AI manifest. The body is an ALLOW-LISTED projection (name, issue, framing phrase, subtopics, camps with their display fields and variants,
// `tools`), not the raw manifest: a field added to the manifest later is not published by default, and no pack path, persona file, root, repo or `readers` ever appears. The key set is pinned.
// A topic that is not open to anonymous readers is answered `private, no-store`; the default topic and an open topic are cacheable per address (the /t/<id>/ prefix is in the URL).

import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { json, error, statusForError } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';

type Rec = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const pick = (src: Rec, keys: readonly string[]): Rec => {
  const out: Rec = {};
  for (const k of keys) { const v = str(src[k]); if (v !== undefined) out[k] = v; }
  return out;
};

const CAMP_FIELDS = ['key', 'prefix', 'label', 'shortLabel', 'role', 'description', 'color'] as const;
const VARIANT_FIELDS = ['id', 'label', 'description'] as const;

/** The public projection of a manifest's camp: display fields and variants only (no taxonomy file, no persona path). */
function projectCamp(camp: Rec): Rec {
  const variants = Array.isArray(camp.variants) ? (camp.variants as Rec[]).map((v) => pick(v, VARIANT_FIELDS)) : [];
  return { ...pick(camp, CAMP_FIELDS), glyph: projectGlyph(camp.glyph), variants };
}

/** A glyph is a platform glyph NAME or the inner paths of a 24x24 stroke icon (`{ paths: string[] }`, Shared Lib p/76#92): both are copied, anything else is dropped. */
function projectGlyph(glyph: unknown): string | { paths: string[] } | undefined {
  if (typeof glyph === 'string') return glyph;
  const paths = (glyph as { paths?: unknown } | null | undefined)?.paths;
  return Array.isArray(paths) ? { paths: paths.filter((p): p is string => typeof p === 'string') } : undefined;
}

/** The allow-listed manifest body: the keys of the top level are exactly name, issue, domainPhrase, subtopics, camps, modules. `modules` are the two booleans of the topic context (PA t/2603#7: a page must not guess whether its topic has policy actions). */
export function projectManifest(topic: TopicContext): Rec {
  const m = topic.manifest as unknown as { topic: Rec & { framing?: Rec; subtopics?: unknown } };
  return {
    name: str(m.topic.name) ?? '',
    issue: str(m.topic.issue) ?? '',
    domainPhrase: str(m.topic.framing?.domainPhrase) ?? '',
    subtopics: Array.isArray(m.topic.subtopics) ? (m.topic.subtopics as unknown[]).filter((s): s is string => typeof s === 'string') : [],
    camps: (topic.camps as unknown as Rec[]).map(projectCamp), // the context's camps: `shortLabel` is RESOLVED (the manifest's, else the capitalised prefix)
    modules: { policyActions: topic.modules.policyActions === true, empiricalFactCheck: topic.modules.empiricalFactCheck === true },
  };
}

export function registerTopicRoutes(r: Router, ctx: ServerCtx): void {
  const { get } = r;

  get('/api/topic', async (_req, res) => {
    try {
      const topic = await ctx.topic.forRequest(); // the REQUEST's topic, once, passed down; never mixed with current()
      const id: string = topic.id;
      const open = id === ctx.defaultTopicId || (ctx.topic.registry.has(id) && ctx.topic.registry.forTopic(id).anonymousReading);
      res.setHeader('Cache-Control', open ? 'public, max-age=60' : 'private, no-store');
      json(res, { id, isDefault: id === ctx.defaultTopicId, tools: ctx.topicTools(id), manifest: projectManifest(topic) });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'topic', level: 'warn',
        message: 'GET /api/topic failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      res.setHeader('Cache-Control', 'no-store');
      error(res, 'This topic is not available right now', statusForError(err), err);
    }
  });
}
