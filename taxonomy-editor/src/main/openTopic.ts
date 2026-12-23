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

const warn = (message: string): void => {
  console.warn(`WARN openTopic: ${message}`);
  getGlobalRecorder()?.record({ type: 'system.error', component: 'openTopic', level: 'warn', message });
};

function failure(code: string, problem: string, file: string): OpenTopicAnswer {
  const { message } = new ActionableError({
    goal: 'Open the topic of this data folder',
    problem: `${problem} [${code}]`,
    location: file,
    nextSteps: ['Fix topic.json so it passes taxonomy/schemas/topic.schema.json, then reload.'],
    code,
  });
  return { error: { code, message, file } };
}

export async function readOpenTopic(root: string): Promise<OpenTopicAnswer> {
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
    return { id: topic.id, manifest: toPublicTopic(topic), slots: pageCopySlots(topic) };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'openTopic', level: 'warn', message: `The topic at ${root} could not be opened`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    const code = (err as { code?: unknown }).code;
    return failure(typeof code === 'string' ? code : TOPIC_MANIFEST_UNAVAILABLE, err instanceof ActionableError ? err.problem : String(err), file);
  }
}
