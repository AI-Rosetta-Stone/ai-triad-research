// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3360: the example sentences in the fallacy and attribute help are about AI (docs/ux/topic-copy-sort.md). The AI topic keeps them from the
// code; another topic shows its pack's `explainerExamples` entry for the same term id, or no example. The definition is the same for every topic.

import { useCallback } from 'react';
import { BUILTIN_AI_MANIFEST } from '@lib/topic/browser';
import { useTopic } from './TopicProvider';

export interface ExplainerExample {
  readonly text: string;
  /** 'Example (AI Policy)' on the AI topic, 'Example (<topic name>)' on another. */
  readonly heading: string;
}

/** `(term id, the code's AI example)` to the example to show on the open topic, or null. */
export function useExplainerExample(): (termId: string, aiExample: string | undefined) => ExplainerExample | null {
  const topic = useTopic();
  return useCallback((termId, aiExample) => {
    const isAiTopic = topic.id === BUILTIN_AI_MANIFEST.topic.id;
    const examples = topic.wording('explainerExamples');
    const text = isAiTopic ? aiExample : examples && Object.hasOwn(examples, termId) ? examples[termId] : undefined;
    return text ? { text, heading: `Example (${isAiTopic ? 'AI Policy' : topic.name})` } : null;
  }, [topic]);
}
