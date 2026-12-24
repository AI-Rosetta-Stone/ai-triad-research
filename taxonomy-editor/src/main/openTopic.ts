// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3047: the open pack's topic for the desktop page. No Electron import: unit-testable. The reading, validation, public form and page-copy
// rule are the server's own (lib/topic and server/routes/topicPageCopy), so there is no second reader and no second shape.

import path from 'node:path';
import { createFsTopicReader } from '../../../lib/topic/reader.js';
import { createTopicLoader, TOPIC_MANIFEST_FILE, TOPIC_MANIFEST_UNAVAILABLE } from '../../../lib/topic/loader.js';
import { BUILTIN_AI_MANIFEST } from '../../../lib/topic/builtinAi.js';
import { toPublicTopic } from '../../../lib/topic/pageContext.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { pageCopySlots } from '../server/routes/topicPageCopy.js';
import type { OpenTopicAnswer } from './openTopicTypes.js';
import type { TopicContext } from '../../../lib/topic/context.js';

const warn = (message: string): void => {
  console.warn(`WARN openTopic: ${message}`);
  getGlobalRecorder()?.record({ type: 'system.error', component: 'openTopic', level: 'warn', message });
};

type TopicFailure = { error: { code: string; message: string; file: string } };
export type LoadedTopic = { topic: TopicContext } | { noManifest: true } | TopicFailure;

function failure(code: string, problem: string, file: string): TopicFailure {
  const { message } = new ActionableError({
    goal: 'Open the topic of this data folder',
    problem: `${problem} [${code}]`,
    location: file,
    nextSteps: ['Fix topic.json so it passes taxonomy/schemas/topic.schema.json, then restart the app.'],
    code,
  });
  return { error: { code, message, file } };
}

/** The topic of the pack at `root`, read and validated; never the AI topic in place of a manifest that is present and unusable. */
export async function loadTopicAt(root: string): Promise<LoadedTopic> {
  const file = path.join(root, TOPIC_MANIFEST_FILE);
  try {
    const reader = createFsTopicReader(root);
    if (await reader.readText(TOPIC_MANIFEST_FILE) === null) {
      warn(`no ${TOPIC_MANIFEST_FILE} at the data root ${root}; the page keeps the built-in AI topic`);
      return { noManifest: true };
    }
    // The fallback is passed for the built-in topic's compat entry, as the server passes it. It must never stand in for this pack's manifest:
    // a load that fell back is an error below.
    const loader = createTopicLoader(reader, { packRoot: root, fallback: BUILTIN_AI_MANIFEST, warn: (_level, message) => warn(message) });
    const topic = await loader.load();
    const stats = loader.stats().main;
    if (stats && stats.fallbacks > 0) {
      return failure(stats.degraded?.code ?? TOPIC_MANIFEST_UNAVAILABLE, stats.degraded?.reason ?? `${TOPIC_MANIFEST_FILE} could not be read`, file);
    }
    return { topic };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'openTopic', level: 'warn', message: `The topic at ${root} could not be opened`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    const code = (err as { code?: unknown }).code;
    return failure(typeof code === 'string' ? code : TOPIC_MANIFEST_UNAVAILABLE, err instanceof ActionableError ? err.problem : String(err), file);
  }
}

/** `atStart` is the main process's start-up read (t/3121): the page is answered from it, so the two never disagree. */
export async function readOpenTopic(root: string, atStart?: LoadedTopic): Promise<OpenTopicAnswer> {
  const loaded = atStart ?? await loadTopicAt(root);
  if (!('topic' in loaded)) return loaded;
  try {
    return { id: loaded.topic.id, manifest: toPublicTopic(loaded.topic), slots: pageCopySlots(loaded.topic) };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'openTopic', level: 'warn', message: `The topic at ${root} has no public form`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return failure(TOPIC_MANIFEST_UNAVAILABLE, String(err), path.join(root, TOPIC_MANIFEST_FILE));
  }
}
