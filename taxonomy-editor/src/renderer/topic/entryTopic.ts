// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2604: resolve the topic context before the first render. The default topic makes no request and stays exactly as before.
// Another topic comes from its public answer, never from the built-in AI context. Every failure is a named error outcome, not a fallback.

import { BUILTIN_AI_CONTEXT, createPageTopicContext, type TopicContext } from '@lib/topic/browser';
import { getTopicManifest, type TopicManifestAnswer } from '../bridge/topicManifest';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export type EntryTopicError = 'unknown' | 'unavailable' | 'load';
export type EntryTopic = { kind: 'ready'; context: TopicContext } | { kind: 'error'; error: EntryTopicError };
type Loader = (id: string) => Promise<TopicManifestAnswer>;

// t/2794: an unknown key in the answer is ignored (the load goes on), and the ignoring is recorded, never silent.
function warnIgnoredKeys(message: string): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-entry', level: 'warn', message, error: { name: 'IgnoredTopicKeys', message } });
}

export async function resolveEntryTopic(topicId: string | null, load: Loader = getTopicManifest): Promise<EntryTopic> {
  if (topicId === null) return { kind: 'ready', context: BUILTIN_AI_CONTEXT };
  try {
    const answer = await load(topicId);
    return { kind: 'ready', context: createPageTopicContext(topicId, answer.manifest, { warn: warnIgnoredKeys }) };
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    const e = err as Error;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-entry', level: 'warn', message: 'Topic entry context could not be built', error: { name: e?.name ?? 'Error', message: String(err), stack: e?.stack } });
    return { kind: 'error', error: code === 'topic_unknown' ? 'unknown' : code === 'topic_unavailable' ? 'unavailable' : 'load' };
  }
}
