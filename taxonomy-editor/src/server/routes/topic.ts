// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2603 (t/2170 step B, TL ruling t/2603#3): GET /api/topic answers the REQUEST topic's manifest, so a page under another topic's address can build its own topic context
// (the pilot's browser pass, t/2604, t/2587). The context is `ctx.topic.forRequest()`: the request's topic, never the default's; a topic whose manifest cannot be loaded answers the
// resolver's fixed 503, never the built-in AI manifest. The body's manifest is `toPublicTopic(topic)` (lib/topic/pageContext.ts, t/2697), the ONE public form the page also parses strictly (a manifest it refuses is the fixed 5xx, never a partial body), not the raw manifest: a field added to the manifest later is not published by default, and no pack path, persona file, root, repo or `readers` ever appears. The key set is pinned.
// A topic that is not open to anonymous readers is answered `private, no-store`; the default topic and an open topic are cacheable per address (the /t/<id>/ prefix is in the URL).

import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { toPublicTopic } from '../../../../lib/topic/pageContext.js';
import { json, error, statusForError } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { topicIsOpen } from './topicOpen.js';
import { pageCopySlots } from './topicPageCopy.js';
import { offersPersonas, topicPersonasAnswer } from './topicPersonas.js';
import { sourceMarksAnswer } from './topicSourceMarks.js';
import { NOT_AVAILABLE_BODY } from '../routeTopicClasses.js';

export function registerTopicRoutes(r: Router, ctx: ServerCtx): void {
  const { get } = r;

  get('/api/topic', async (_req, res) => {
    try {
      const topic = await ctx.topic.forRequest(); // the REQUEST's topic, once, passed down; never mixed with current()
      const id: string = topic.id;
      const open = topicIsOpen(ctx, id);
      res.setHeader('Cache-Control', open ? 'public, max-age=60' : 'private, no-store');
      json(res, { id, isDefault: id === ctx.defaultTopicId, tools: ctx.topicTools(id), manifest: toPublicTopic(topic) });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'topic', level: 'warn',
        message: 'GET /api/topic failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      res.setHeader('Cache-Control', 'no-store');
      error(res, 'This topic is not available right now', statusForError(err), err);
    }
  });

  // t/2868: the request topic's page-copy slots (registry mark `pageCopy`, t/2869), for the words a reading page shows from the pack. Same reading rules and cache rule as /api/topic.
  get('/api/topic/page-copy', async (_req, res) => {
    try {
      const topic = await ctx.topic.forRequest();
      res.setHeader('Cache-Control', topicIsOpen(ctx, topic.id) ? 'public, max-age=60' : 'private, no-store');
      json(res, { id: topic.id, slots: pageCopySlots(topic) });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'topic', level: 'warn',
        message: 'GET /api/topic/page-copy failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      res.setHeader('Cache-Control', 'no-store');
      error(res, 'This topic is not available right now', statusForError(err), err);
    }
  });

  // t/3154 (D-148): the request topic's nodes with no source, for the hosted mark. Same reading rules and cache rule as /api/topic.
  get('/api/topic/source-marks', async (_req, res) => {
    try {
      const topic = await ctx.topic.forRequest();
      res.setHeader('Cache-Control', topicIsOpen(ctx, topic.id) ? 'public, max-age=60' : 'private, no-store');
      json(res, await sourceMarksAnswer(ctx, topic));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'topic', level: 'warn',
        message: 'GET /api/topic/source-marks failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      res.setHeader('Cache-Control', 'no-store');
      error(res, 'The sources of this topic could not be checked', statusForError(err), err);
    }
  });

  // t/2750: the request topic's personas and wording, for the Debate and Chat pages. A persona pack error answers this request with the resolver's code; it sets no process-wide state.
  get('/api/topic/personas', async (_req, res) => {
    try {
      const topic = await ctx.topic.forRequest();
      if (!offersPersonas(ctx, topic.id)) {
        res.setHeader('Cache-Control', 'no-store');
        json(res, NOT_AVAILABLE_BODY, 403);
        return;
      }
      res.setHeader('Cache-Control', topicIsOpen(ctx, topic.id) ? 'public, max-age=60' : 'private, no-store');
      json(res, await topicPersonasAnswer(ctx, topic));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'topic', level: 'warn',
        message: 'GET /api/topic/personas failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      res.setHeader('Cache-Control', 'no-store');
      const { code, problem } = err as { code?: unknown; problem?: unknown };
      if (typeof code === 'string' && code.startsWith('persona_')) json(res, { error: String(problem), code }, 500);
      else error(res, 'This topic is not available right now', statusForError(err), err);
    }
  });
}
