// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What a row of the topic switcher says about a folder (docs/ux/new-topic-flow.md section 7). Reads files only: no git runs
// in a folder for being on the list. No Electron import.

import fs from 'fs';
import path from 'path';
import { BUILTIN_AI_CONTEXT } from '../../../lib/topic/browser.js';
import { createFsTopicReader } from '../../../lib/topic/reader.js';
import { packFolderState } from '../../../lib/topic/setupState.js';
import type { SetupFlow } from '../../../lib/topic/setupSchema.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { loadTopicAt } from './openTopic.js';
import { shown } from './topicCheck.js';

export interface TopicRow {
  /** Null when the folder is missing or cannot be read. */
  state: 'builtin' | 'setup' | 'ready' | null;
  /** 1 to 5 while `state` is `setup`, else null. */
  step: number | null;
  description: string | null;
  /** Documents were read into this topic, and they are not on this computer (t/3462). */
  documentsMissing: boolean;
}

const UNKNOWN: TopicRow = { state: null, step: null, description: null, documentsMissing: false };
// The built-in topic keeps its documents in its own place, not in sources/.
const builtIn = (): TopicRow => ({ state: 'builtin', step: null, description: shown(BUILTIN_AI_CONTEXT.summary), documentsMissing: false });
const SETUP_STAGES = ['1', '2', '3', '4', '5'] as const;

/** The first of the five setup steps the person has not approved, or null once all are. */
function stepToDo(flow: SetupFlow): number | null {
  const stage = SETUP_STAGES.find((id) => flow.stages[id]?.state !== 'approved');
  return stage ? Number(stage) : null;
}

/** A folder that is gone reads as one with no topic files, which would call it built in. */
const isFolder = (folder: string): boolean => fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false;

/**
 * A topic's documents are in sources/, which its repository ignores, so a copy from elsewhere arrives without them. The
 * summaries made from them do travel: a topic with none has no documents yet, and nothing is missing.
 */
function documentsMissing(folder: string): boolean {
  const summaries = path.join(folder, 'summaries');
  return !isFolder(path.join(folder, 'sources')) && isFolder(summaries) && fs.readdirSync(summaries).some((name) => name.endsWith('.json'));
}

export async function describeTopicFolder(folder: string): Promise<TopicRow> {
  try {
    if (!isFolder(folder)) return UNKNOWN;
    const state = await packFolderState(createFsTopicReader(folder), (message) => console.warn(`WARN topicRow: ${message}`));
    if (state.kind === 'broken') return UNKNOWN;
    if (state.kind === 'not_a_pack') return builtIn();
    const step = state.flow ? stepToDo(state.flow) : null;
    if (state.kind === 'in_setup') {
      const issue = state.flow.pending?.issue;
      return { state: 'setup', step: step ?? SETUP_STAGES.length, description: issue ? shown(issue) : null, documentsMissing: documentsMissing(folder) };
    }
    const loaded = await loadTopicAt(folder);
    if (!('topic' in loaded)) return UNKNOWN;
    if (loaded.topic.id === BUILTIN_AI_CONTEXT.id) return builtIn();
    return { state: step === null ? 'ready' : 'setup', step, description: shown(loaded.topic.summary), documentsMissing: documentsMissing(folder) };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'topicRow', level: 'warn', message: `The folder ${folder} could not be read for the topic list`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return UNKNOWN;
  }
}
