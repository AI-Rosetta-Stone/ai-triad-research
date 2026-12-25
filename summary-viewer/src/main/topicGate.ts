// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Which topic folders Summary Viewer may open (t/3364, t/3366). The app opens the AI topic; a folder that is another topic's pack,
 * a topic still in setup, or a broken one is blocked — the app says so and offers no writes and no AI calls while blocked. The
 * classification is `packFolderState` from lib/topic: the platform already tells these states apart (t/3364#3 corrected the original
 * spec — a missing topic.json with only setup/flow.json is NOT the AI topic). `packFolderState` does not return the topic id, so the
 * `pack` case reads the manifest's own id to tell the AI topic from another topic's.
 *
 * Reads stay enabled (t/3364#3); only the pack-writing and AI-spending channels are refused, and only while blocked.
 */

import { BUILTIN_AI_MANIFEST, TOPIC_MANIFEST_FILE, createFsTopicReader, packFolderState } from '../../../lib/topic/index.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

/** What the main process decided about the open topic folder. `open: true` is today's behaviour; every other case blocks. */
export type TopicGateState =
  | { open: true }
  | { open: false; reason: 'other_topic'; topicId: string; topicName: string }
  | { open: false; reason: 'in_setup' }
  | { open: false; reason: 'broken'; detail: string }
  // 'check_failed' is produced only by the renderer, when the gate call itself rejects (Design, p/426#26); main never emits it.
  | { open: false; reason: 'check_failed'; detail: string };

export const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);

/**
 * Classifies the topic folder at `dataRoot`. Never throws: a root that cannot be read is reported as `broken` with the reason, so the
 * app always has a state to show. The warnings go to the console and the flight recorder (never silently).
 */
export async function readTopicGate(dataRoot: string): Promise<TopicGateState> {
  const reader = createFsTopicReader(dataRoot);
  const warn = (message: string): void => {
    console.warn(`[SummaryViewer] WARN topic gate: ${message}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-gate', level: 'warn', message });
  };

  let state;
  try {
    state = await packFolderState(reader, warn);
  } catch (err) {
    // The root itself is missing, unreadable, or a link that leaves it: blocked with the reason, never a silent open.
    console.warn(`[SummaryViewer] WARN topic gate: the data root cannot be read: ${errText(err)}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-gate', level: 'error', message: 'topic gate read failed', error: { name: 'TopicGateReadError', message: errText(err) } });
    return { open: false, reason: 'broken', detail: errText(err) };
  }

  switch (state.kind) {
    case 'not_a_pack':
      // No topic.json and no setup/flow.json: not a topic folder at all. Today's behaviour — the app opens the AI topic.
      return { open: true };
    case 'in_setup':
      // A topic still being set up (only setup/flow.json): blocked, with its own message. Do not name the Taxonomy Editor here —
      // it cannot open such a topic yet either (t/3364#3, t/3344#2).
      return { open: false, reason: 'in_setup' };
    case 'broken':
      return { open: false, reason: 'broken', detail: state.reason };
    case 'pack': {
      // packFolderState guarantees topic.json parsed as a manifest. Read its id (and name, for the message) from the manifest itself.
      const text = await reader.readText(TOPIC_MANIFEST_FILE);
      let id = '';
      let name = '';
      try {
        const manifest = JSON.parse(text ?? '{}') as { topic?: { id?: unknown; name?: unknown } };
        id = typeof manifest.topic?.id === 'string' ? manifest.topic.id : '';
        name = typeof manifest.topic?.name === 'string' ? manifest.topic.name : '';
      } catch {
        /* telemetry — silent by design */ // packFolderState already parsed this file; a failed re-read leaves id '' and blocks below
      }
      if (id === BUILTIN_AI_MANIFEST.topic.id) return { open: true };
      return { open: false, reason: 'other_topic', topicId: id, topicName: name || id };
    }
  }
}
