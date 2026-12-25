// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3116: the camp names an inquiry answer is shown under are the open topic's. The AI topic keeps its own wording ('Cross-Cutting' included).

import { useMemo } from 'react';
import { useTopic } from '../../topic/TopicProvider';
import { useIntroCopy } from '../../topic/useIntroCopy';
import { CAMP_LABELS } from './inquiryDisplay';

export function useInquiryCamps() {
  const topic = useTopic();
  const { isAiTopic } = useIntroCopy();
  return useMemo(() => ({
    isAiTopic,
    topic,
    campLabel: (prefix: string): string =>
      (isAiTopic ? (CAMP_LABELS as Record<string, string>)[prefix] : topic.camps.find((c) => c.prefix === prefix)?.label) ?? prefix,
    /** For an export: absent means the AI topic's own labels and colours. */
    exportCamps: isAiTopic ? undefined : topic.camps,
  }), [topic, isAiTopic]);
}
