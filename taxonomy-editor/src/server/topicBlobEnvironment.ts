// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2172 PR3 (ServerStorage p/52#473): which container set the per-topic blob stores use. A process with a blob account must KNOW whether it is staging or prod: a staging
// process misread as prod would write staging's blobs into prod's containers. The platform injects CONTAINER_APP_NAME on every hosted revision, and `AI_TRIAD_ENV` is the
// explicit backstop (`staging` or `prod`); when the account is configured and NEITHER names the environment the answer is a refusal at startup, never a guess.
// Without an account (every local run) the blobs live on disk and the environment does not matter, so the answer is the safe default 'prod' and nothing is refused.

import { ActionableError } from '../../../lib/debate/errors.js';
import type { TopicEnvironment } from './storage/topicBlobKinds.js';

export function topicBlobEnvironment(env: NodeJS.ProcessEnv): TopicEnvironment {
  const appName = (env.CONTAINER_APP_NAME ?? '').trim();
  const explicit = (env.AI_TRIAD_ENV ?? '').trim().toLowerCase();
  if (/staging/i.test(appName) || explicit === 'staging') return 'staging';
  if (appName !== '' || explicit === 'prod') return 'prod';
  if ((env.AZURE_STORAGE_ACCOUNT_URL ?? '').trim() === '') return 'prod'; // disk only: the environment is not used
  throw new ActionableError({
    goal: 'Choose the per-topic blob containers',
    problem: 'AZURE_STORAGE_ACCOUNT_URL is set but neither CONTAINER_APP_NAME nor AI_TRIAD_ENV says whether this is staging or prod',
    location: 'server/topicBlobEnvironment.ts',
    nextSteps: ['Set AI_TRIAD_ENV=staging or AI_TRIAD_ENV=prod on this process (a hosted revision gets CONTAINER_APP_NAME from the platform).'],
  });
}
