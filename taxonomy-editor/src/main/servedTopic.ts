// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3121: the one choice of topic the main process serves, made once at start. No Electron import: unit-testable.
// The AI pack, or a data root with no manifest, is served the built-in AI topic as before. A manifest that is present and unusable is
// 'refused': no taxonomy is read or written, and the AI topic never stands in for it.

import { BUILTIN_AI_CONTEXT } from '../../../lib/topic/browser.js';
import type { TopicContext } from '../../../lib/topic/context.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { loadTopicAt, type LoadedTopic } from './openTopic.js';

export type ServedTopic =
  | { kind: 'ai'; ctx: TopicContext }
  | { kind: 'pack'; ctx: TopicContext }
  /** `ctx` is for handler registration only; nothing may be read or written under it (see assertTopicServed). */
  | { kind: 'refused'; ctx: TopicContext; error: { code: string; message: string } };

let served: ServedTopic = { kind: 'ai', ctx: BUILTIN_AI_CONTEXT };
let loadedAtStart: LoadedTopic | undefined;

export async function chooseServedTopic(root: string): Promise<ServedTopic> {
  const loaded = await loadTopicAt(root);
  loadedAtStart = loaded;
  if ('error' in loaded) served = { kind: 'refused', ctx: BUILTIN_AI_CONTEXT, error: loaded.error };
  else if (!('topic' in loaded) || loaded.topic.id === BUILTIN_AI_CONTEXT.id) served = { kind: 'ai', ctx: BUILTIN_AI_CONTEXT };
  else served = { kind: 'pack', ctx: loaded.topic };
  return served;
}

export function servedTopic(): ServedTopic { return served; }

/** What the start-up choice read, so the page is answered from the same manifest as the main process. Undefined before the choice. */
export function topicLoadedAtStart(): LoadedTopic | undefined { return loadedAtStart; }

/** Throws the manifest's reason when the topic is refused. */
export function assertTopicServed(): void {
  if (served.kind !== 'refused') return;
  const { code, message } = served.error;
  throw new ActionableError({
    goal: 'Read or write the data of the open topic',
    problem: message,
    location: 'main/servedTopic.ts',
    nextSteps: ['Fix topic.json, then restart the app.'],
    code,
  });
}

/** Test seam: back to the state before the choice. */
export function resetServedTopic(): void {
  served = { kind: 'ai', ctx: BUILTIN_AI_CONTEXT };
  loadedAtStart = undefined;
}
