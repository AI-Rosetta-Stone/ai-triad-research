// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3509: the tag registry is the AI camps'. Another topic has no tags, whatever it calls its camps.

import { isBuiltinTopic } from '@lib/debate/seatInfo';
import { loadPovTagRegistry, type PovTagRegistry } from '@lib/schema/povTags';
import type { TopicContext } from '@lib/topic/browser';

const NO_TAGS = { povs: {} } as unknown as PovTagRegistry;

export const tagRegistryFor = (topic: Pick<TopicContext, 'id'>): PovTagRegistry => (isBuiltinTopic(topic) ? loadPovTagRegistry() : NO_TAGS);
