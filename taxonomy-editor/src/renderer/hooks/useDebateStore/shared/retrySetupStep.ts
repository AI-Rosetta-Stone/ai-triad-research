// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3730: what Retry does when the spent free pool paused a debate before its openings. It redoes the step that stopped,
// told from what the debate already holds.

import type { DebateStore } from '../types';

let pausedReEvaluation: { debateId: string; text: string } | null = null;

/** The suggested topic whose re-evaluation the spent pool paused; null once another step starts. */
export function notePausedReEvaluation(paused: { debateId: string; text: string } | null): void {
  pausedReEvaluation = paused;
}

export async function retryPausedSetupStep(get: () => DebateStore): Promise<void> {
  const { activeDebate, setError } = get();
  if (!activeDebate) return;
  setError(null);
  if (pausedReEvaluation?.debateId === activeDebate.id) {
    await get().reEvaluateSuggestedTopic(pausedReEvaluation.text);
    return;
  }
  const { transcript, topic } = activeDebate;
  const answer = [...transcript].reverse().find(e => e.type === 'answer');
  if (answer) { // the topic synthesis, or what follows it
    if (topic.refined === null) await get().submitAnswersAndSynthesize(answer.content);
    else await get().beginDebate();
    return;
  }
  const questionsFailed = transcript.some(e => e.type === 'system' && e.content.startsWith('Failed to generate clarifying questions'));
  if (activeDebate.source_type === 'topic' && !topic.critique && !questionsFailed) await get().runTopicCritique();
  else await get().runClarification(); // returns at once when the questions are there; their controls are on screen
}
