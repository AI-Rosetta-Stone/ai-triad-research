// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getDataRootPath } from '../fileIO.js';
import { topicLoadedAtStart } from '../servedTopic.js';
import { readOpenTopic } from '../openTopic.js';
import { readTopicPersonas } from '../topicPersonas.js';
import { trustedHandle } from './trustedHandle.js';

/** t/3047, t/2751. The data root is read on every call, so a changed root answers its own pack. */
export function registerTopicHandlers(): void {
  trustedHandle('get-open-topic', () => readOpenTopic(getDataRootPath(), topicLoadedAtStart()));
  trustedHandle('get-topic-personas', () => readTopicPersonas(getDataRootPath(), topicLoadedAtStart()));
}
