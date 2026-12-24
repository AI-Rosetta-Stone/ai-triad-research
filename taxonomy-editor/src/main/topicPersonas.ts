// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2751: the open pack's personas and wording for the desktop page, read through lib/debate's Node resolver (no second reader).
// The pack is the one at the data root, as for get-open-topic (t/3047). No Electron import: unit-testable.

import { resolvePackPersonas } from '../../../lib/debate/personaResolverNode.js';
import { createTopicContext } from '../../../lib/topic/context.js';
import { BUILTIN_AI_MANIFEST } from '../../../lib/topic/builtinAi.js';
import { WORDING_SLOTS } from '../../../lib/topic/wording.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { loadTopicAt, type LoadedTopic } from './openTopic.js';
import type { TopicPersonasAnswer } from './topicPersonasTypes.js';

export async function readTopicPersonas(root: string, atStart?: LoadedTopic): Promise<TopicPersonasAnswer> {
  const loaded = atStart ?? await loadTopicAt(root);
  if ('error' in loaded) return { error: { code: loaded.error.code, message: loaded.error.message } };
  try {
    // A root with no manifest is the built-in AI topic: its pack paths under this root, with the resolver's own WARN fallback.
    const topic = 'topic' in loaded ? loaded.topic : createTopicContext(BUILTIN_AI_MANIFEST, { packRoot: root });
    const { defaults, variants, provenance, source, files, behaviourRevision } = resolvePackPersonas(topic, (line) => console.warn(line));
    const wording = Object.fromEntries(WORDING_SLOTS.flatMap((slot) => {
      const value = topic.wording(slot.id);
      return value === undefined ? [] : [[slot.id, value]];
    }));
    return { id: topic.id, personas: { defaults, variants, provenance, source, files }, behaviourRevision, wording };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'topicPersonas', level: 'warn', message: `The personas of the pack at ${root} could not be read`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    const code = (err as { code?: unknown }).code;
    return { error: { code: typeof code === 'string' ? code : 'persona_file_unreadable', message: err instanceof Error ? err.message : String(err) } };
  }
}
