// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2762: renders the topic's camp colour bind (campColorCss) once, under TopicProvider. The bind points each
// camp's --color-<prefix> and --bg-<prefix> tokens at its palette slot, so the panes keep reading token names
// they always read and a different topic renders in its own colours. A topic switch is a full page load, so
// there is nothing to tear down.
import type { JSX } from 'react';
import { useTopic } from './TopicProvider';
import { campColorCss } from './campColors';

export function CampColorTokens(): JSX.Element {
  const topic = useTopic();
  return <style data-camp-colors>{campColorCss(topic)}</style>;
}