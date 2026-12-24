// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3191: what runs a setup command. The real one is t/3192; until it lands, every run is refused plainly.

import type { TopicCommandRequest, TopicFlowRead, TopicPlanOutcome, TopicProgressEvent, TopicStepResult } from '../../shared/topicSetupContract.js';

export interface TopicSetupRunner {
  plan(request: TopicCommandRequest): Promise<TopicPlanOutcome>;
  run(request: TopicCommandRequest, onProgress: (event: TopicProgressEvent) => void, cancel: AbortSignal): Promise<TopicStepResult>;
  readFlow(): Promise<TopicFlowRead>;
}

export function internalFailure(request: TopicCommandRequest, problem: string): TopicStepResult {
  return {
    command: request.command, status: 'Failed', calls: 0, costUsd: 0, done: [], remaining: [],
    error: { code: 'Internal', goal: 'Set up a new topic', problem, location: 'topicSetup', nextSteps: ['Restart the app and try again.'] },
  };
}

const NOT_BUILT = 'This version of the app cannot run the topic setup commands yet.';

export const notBuiltRunner: TopicSetupRunner = {
  plan: async (request) => ({ ok: false, failure: internalFailure(request, NOT_BUILT) }),
  run: async (request) => internalFailure(request, NOT_BUILT),
  readFlow: async () => ({ state: 'absent' }),
};
