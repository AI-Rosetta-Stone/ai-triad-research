// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2651 (t/1970 S2b-3): the edge browser's camp labels, colours and node-id prefixes are the topic's own, read from its context, not from the AI topic's static `POV_META`.

import { useMemo } from 'react';
import { createPovMeta, type PovMetaSet } from '@lib/electron-shared/povMeta';
import { useTopic } from '../../topic/TopicProvider';

export function usePovMeta(): PovMetaSet {
  const topic = useTopic();
  return useMemo(() => createPovMeta(topic), [topic]);
}
