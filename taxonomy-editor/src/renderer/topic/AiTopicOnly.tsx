// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3463: the explainer pages carry figures counted over the AI taxonomy ("34 nodes, mostly safetyist"). They are true of the AI
// topic only, so another topic shows nothing in their place. The definitions beside them hold for every topic.

import type { ReactNode } from 'react';
import { isBuiltinTopic } from '@lib/debate/seatInfo';
import { useTopic } from './TopicProvider';

export function AiTopicOnly({ children }: { children: ReactNode }) {
  return isBuiltinTopic(useTopic()) ? <>{children}</> : null;
}
