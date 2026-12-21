// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S5 test helper for the community tests: the built-in AI pack's topic context (camps acc, saf, skp), the topic every existing community test ran under before the
// topic became a required argument. `nonAiTopicContext` (nonAiTopicContext.ts) is the other topic, with camps utl and reg.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createTopicContext, type TopicContext } from '../../../../lib/topic/context.js';
import { parseTopicManifest } from '../../../../lib/topic/parse.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const AI_PACK = JSON.parse(fs.readFileSync(path.join(here, '..', '..', '..', '..', 'lib', 'topic', '__fixtures__', 'ai-pack-topic.json'), 'utf8')) as unknown;

export const aiTopic: TopicContext = createTopicContext(parseTopicManifest(AI_PACK, 'communityTopics test helper'), { packRoot: 'D:/topics/ai' });
export { nonAiTopicContext } from './nonAiTopicContext.js';
