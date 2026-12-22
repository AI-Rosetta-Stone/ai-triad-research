// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2728: binds the topic's camp colour tokens (see campColors.ts). Rendered once under the TopicProvider; a topic switch is a full page load, so it never changes.

import { useMemo } from 'react';
import { useTopic } from './TopicProvider';
import { campColorCss } from './campColors';

export function CampColorTokens() {
  const topic = useTopic();
  const css = useMemo(() => campColorCss(topic), [topic]);
  return css ? <style data-camp-colors>{css}</style> : null;
}
