// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2819: the Node byte adapter for the pure pack persona resolver. No resolved set is cached at module scope.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TopicContext } from '../topic/browser.js';
import type { PersonaReader, PersonaResolveOptions, ResolvedPersonaSet } from './personaResolver.js';
import { resolveTopicPersonas, topicBehaviourRevision, type TopicPersonas } from './topicRevision.js';
import { ActionableError } from './errors.js';
import type { CampSlice } from './campSlice.js';
import { assertExportTopic } from './sessionTopic.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

const SOUL_DOCS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'soul-docs');

/** The legacy code persona files, for the built-in AI topic only (the resolver decides when). */
export const builtinPersonaReader: PersonaReader = file => {
  const name = file.variantId === null ? `${file.campKey}.soul.json` : `${file.campKey}.${file.variantId}.soul.json`;
  return fs.readFileSync(path.join(SOUL_DOCS_DIR, name), 'utf8');
};

/** Read the active pack, falling back to the legacy code souls only through the core's built-in-topic-id rule. */
export function resolvePackPersonas(ctx: TopicContext, warn?: PersonaResolveOptions['warn']): TopicPersonas {
  return resolveTopicPersonas(ctx, file => fs.readFileSync(file.path, 'utf8'), { warn, fallbackRead: builtinPersonaReader });
}

/**
 * The revision to record for a debate (t/2821), for a host that writes calibration rows. `topic` is the whole context the host holds; `session` is
 * the debate, and one run under another topic is refused. `personas` is the set the debate ran with, when the host still holds it; else the topic's
 * files are read. A bare camp list is refused: the built-in topic is never a stand-in. A failure is recorded as a WARN and thrown, so the host skips
 * the calibration point.
 */
export function topicRevisionFor(topic: CampSlice, session: { id?: string; topic_id?: string }, personas?: Pick<ResolvedPersonaSet, 'normalizedFiles'>): string {
  try {
    assertExportTopic(session, topic.id, 'topicRevisionFor', 'Record a calibration point');
    if (!('personaFiles' in topic)) {
      throw new ActionableError({
        goal: 'Record the behaviour revision of a debate',
        problem: `topic ${topic.id} was passed as a camp list, not a whole topic context`,
        location: 'lib/debate/personaResolverNode.ts topicRevisionFor',
        nextSteps: ['Pass the TopicContext of the debate (the loader or the resolver gives it).'],
      });
    }
    const ctx = topic as TopicContext;
    return topicBehaviourRevision(ctx, (personas ?? resolvePackPersonas(ctx)).normalizedFiles);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'calibration-io', level: 'warn', debate_id: session.id,
      message: `No behaviour revision for topic ${topic.id}; the calibration point is skipped. err=${String(err)}`,
    });
    throw err;
  }
}
