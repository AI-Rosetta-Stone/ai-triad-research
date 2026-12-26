// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3191: what runs a setup command: psRunner.ts (t/3192), or the development stand-in.

import type { TopicCampsRead, TopicCommandRequest, TopicFlowRead, TopicPlanOutcome, TopicProgressEvent, TopicScopeRead, TopicSeedsRead, TopicStepResult, TopicSubtopicsRead, TopicTestDebateRead, TopicVoicesRead } from '../../shared/topicSetupContract.js';

export interface TopicSetupRunner {
  plan(request: TopicCommandRequest): Promise<TopicPlanOutcome>;
  /** `folder`: one the main process chose, for a command that would otherwise ask. Never from the page. */
  run(request: TopicCommandRequest, onProgress: (event: TopicProgressEvent) => void, cancel: AbortSignal, folder?: string): Promise<TopicStepResult>;
  readFlow(): Promise<TopicFlowRead>;
  readScope(): Promise<TopicScopeRead>;
  readSubtopics(): Promise<TopicSubtopicsRead>;
  readCamps(): Promise<TopicCampsRead>;
  readSeeds(): Promise<TopicSeedsRead>; // t/3475
  readVoices(): Promise<TopicVoicesRead>;
  readTestDebate(): Promise<TopicTestDebateRead>;
}

export function internalFailure(request: TopicCommandRequest, problem: string): TopicStepResult {
  return {
    command: request.command, status: 'Failed', calls: 0, costUsd: 0, done: [], remaining: [],
    error: { code: 'Internal', goal: 'Set up a new topic', problem, location: 'topicSetup', nextSteps: ['Restart the app and try again.'] },
  };
}
