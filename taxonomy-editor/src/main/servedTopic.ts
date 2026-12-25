// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3121: the one choice of topic the main process serves, made once at start. No Electron import: unit-testable.
// The AI pack, or a data root with no manifest, is served the built-in AI topic as before. A manifest that is present and unusable is
// 'refused': no taxonomy is read or written, and the AI topic never stands in for it.

import path from 'path';
import { BUILTIN_AI_CONTEXT } from '../../../lib/topic/browser.js';
import type { TopicContext } from '../../../lib/topic/context.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { loadTopicAt, type LoadedTopic } from './openTopic.js';
import { createFsTopicReader } from '../../../lib/topic/reader.js';
import { packFolderState } from '../../../lib/topic/setupState.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

export type ServedTopic =
  | { kind: 'ai'; ctx: TopicContext }
  | { kind: 'pack'; ctx: TopicContext }
  /** t/3407: a new topic with setup progress and no topic.json yet. Only the setup commands work in it; `ctx` as for 'refused'. */
  | { kind: 'setup'; ctx: TopicContext; pending: { topicId?: string; name?: string } }
  /** `ctx` is for handler registration only; nothing may be read or written under it (see assertTopicServed). */
  | { kind: 'refused'; ctx: TopicContext; error: { code: string; message: string } };

let served: ServedTopic = { kind: 'ai', ctx: BUILTIN_AI_CONTEXT };
let loadedAtStart: LoadedTopic | undefined;

type NoManifest =
  | { pending: { topicId?: string; name?: string } }
  /** Setup progress that cannot be used: serving such a folder as the AI topic would write AI content into a new topic. */
  | { broken: string }
  | null;

/** What a folder without topic.json is. An unreadable folder is neither: it is served as before. */
async function withoutManifest(root: string): Promise<NoManifest> {
  try {
    const state = await packFolderState(createFsTopicReader(root), (message) => console.warn(`WARN servedTopic: ${message}`));
    if (state.kind === 'broken') return { broken: state.reason };
    return state.kind === 'in_setup' ? { pending: { topicId: state.flow.pending?.topicId, name: state.flow.pending?.name } } : null;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'servedTopic', level: 'warn', message: `The folder ${root} could not be read for setup progress`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return null;
  }
}

export async function chooseServedTopic(root: string): Promise<ServedTopic> {
  const loaded = await loadTopicAt(root);
  loadedAtStart = loaded;
  const bare = 'noManifest' in loaded ? await withoutManifest(root) : null;
  if (bare && 'broken' in bare) {
    const error = { code: 'TOPIC_SETUP_UNREADABLE', message: `This topic's setup progress cannot be used: ${bare.broken}`, file: path.join(root, 'setup', 'flow.json') };
    loadedAtStart = { error };
    served = { kind: 'refused', ctx: BUILTIN_AI_CONTEXT, error };
  } else if (bare) served = { kind: 'setup', ctx: BUILTIN_AI_CONTEXT, pending: bare.pending };
  else if ('error' in loaded) served = { kind: 'refused', ctx: BUILTIN_AI_CONTEXT, error: loaded.error };
  else if (!('topic' in loaded) || loaded.topic.id === BUILTIN_AI_CONTEXT.id) served = { kind: 'ai', ctx: BUILTIN_AI_CONTEXT };
  else served = { kind: 'pack', ctx: loaded.topic };
  return served;
}

export function servedTopic(): ServedTopic { return served; }

/** What the start-up choice read, so the page is answered from the same manifest as the main process. Undefined before the choice. */
export function topicLoadedAtStart(): LoadedTopic | undefined { return loadedAtStart; }

/** Throws the manifest's reason when the topic is refused, and for a topic still in setup. */
export function assertTopicServed(): void {
  if (served.kind === 'setup') {
    throw new ActionableError({
      goal: 'Read or write the data of the open topic',
      problem: 'This topic is still being set up.',
      location: 'main/servedTopic.ts',
      nextSteps: ['Finish the setup steps, then restart the app.'],
      code: 'TOPIC_IN_SETUP',
    });
  }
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
