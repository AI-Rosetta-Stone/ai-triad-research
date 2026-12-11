// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S0: test helpers so a component test that reads useTopic() wraps in one line. The test stands for the app's edge, so it
// may import BUILTIN_AI_CONTEXT here (the only renderer file besides index.tsx that does).

import type { ReactElement, ReactNode } from 'react';
import { render, type RenderOptions, type RenderResult } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '@lib/topic/browser';
import { TopicProvider } from './TopicProvider';

/** A wrapper component filling the provider with `topic` (default: the built-in AI context). */
export function topicWrapper(topic: TopicContext = BUILTIN_AI_CONTEXT) {
  return function Wrapper({ children }: { children?: ReactNode }) {
    return <TopicProvider topic={topic}>{children}</TopicProvider>;
  };
}

/** render() inside a TopicProvider. */
export function renderWithTopic(ui: ReactElement, topic: TopicContext = BUILTIN_AI_CONTEXT, options?: Omit<RenderOptions, 'wrapper'>): RenderResult {
  return render(ui, { ...options, wrapper: topicWrapper(topic) });
}
