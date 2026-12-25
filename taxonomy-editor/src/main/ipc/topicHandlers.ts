// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getDataRootPath } from '../fileIO.js';
import { topicLoadedAtStart } from '../servedTopic.js';
import { readOpenTopic } from '../openTopic.js';
import { readTopicPersonas } from '../topicPersonas.js';
import { readSourceMarks } from '../sourceMarks.js';
import { trustedHandle } from './trustedHandle.js';

/** t/3047, t/2751. Answered from the topic read at start (t/3121), so the page and the main process agree. */
export function registerTopicHandlers(): void {
  trustedHandle('get-open-topic', () => readOpenTopic(getDataRootPath(), topicLoadedAtStart()));
  trustedHandle('get-topic-personas', () => readTopicPersonas(getDataRootPath(), topicLoadedAtStart()));
  trustedHandle('get-source-marks', () => readSourceMarks()); // t/3303
}
