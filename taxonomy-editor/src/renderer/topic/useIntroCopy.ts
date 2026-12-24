// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3130: the open topic's intro copy (the pack's, else Design's neutral wording; the AI constants only for the AI topic). One place resolves it, so every
// screen that shows copy agrees and the AI fallback is warned once per screen.

import { useMemo } from 'react';
import { resolveIntroCopy, type ResolvedIntroCopy } from '@lib/electron-shared/introCopyFor';
import { BUILTIN_AI_MANIFEST } from '@lib/topic/browser';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTopic } from './TopicProvider';

export interface TopicIntroCopy extends ResolvedIntroCopy {
  /** The built-in AI topic: its hand-written chips, two-sided starters and dataset link stay as they were. */
  readonly isAiTopic: boolean;
}

export function useIntroCopy(): TopicIntroCopy {
  const topic = useTopic();
  return useMemo(() => ({
    ...resolveIntroCopy(topic, (message) => getGlobalRecorder()?.record({ type: 'lifecycle', component: 'intro-copy', level: 'warn', message })),
    isAiTopic: topic.id === BUILTIN_AI_MANIFEST.topic.id,
  }), [topic]);
}
