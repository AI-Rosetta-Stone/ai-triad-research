// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S2: where the topic loader's warnings go (RefactorerComplex's carry from the S1b gate, p/376#35: this routing had no caller to test).
// An ERROR from the loader (a manifest that is present but invalid) is logged at error level; everything else at warn. The component is 'topic'.

import { log } from './logger.js';
import type { TopicWarnLevel } from '../../../lib/topic/loader.js';

export function logTopicWarning(level: TopicWarnLevel, message: string): void {
  if (level === 'error') log.server.error({ component: 'topic' }, message);
  else log.server.warn({ component: 'topic' }, message);
}
