// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3173: where the served topic keeps its own files in the user-data folder. The AI topic keeps the paths it has
// always had; another topic gets topics/<id>/. No Electron import: the caller passes app.getPath('userData').

import path from 'path';
import { assertTopicServed, servedTopic } from './servedTopic.js';

export function topicUserDir(userData: string, name: string): string {
  assertTopicServed(); // a refused topic must not fall through to the AI topic's files
  const topic = servedTopic();
  return topic.kind === 'ai' ? path.join(userData, name) : path.join(userData, 'topics', topic.ctx.id, name);
}
