// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1972 (platform/topic separation, phase 2; same shape as taxonomy-editor S0): the ONE way a renderer component reads the topic. The app's edge (index.tsx) fills the
// provider with the built-in AI context; a component calls useTopic(). There is deliberately no module-level constant beside it: two
// providers hold two contexts and never share state (ADR-0004 s4). packRoot is the sentinel '<built-in>' here and is never shown or used
// as a path: a renderer reads no pack files.

import { createContext, useContext, type ReactNode } from 'react';
import { ActionableError } from '@lib/debate/errors';
import type { TopicContext } from '@lib/topic/browser';

const TopicReactContext = createContext<TopicContext | null>(null);

export interface TopicProviderProps {
  topic: TopicContext;
  children?: ReactNode;
}

/** Makes `topic` the context every useTopic() below it reads. */
export function TopicProvider({ topic, children }: TopicProviderProps) {
  return <TopicReactContext.Provider value={topic}>{children}</TopicReactContext.Provider>;
}

/** The topic context of the nearest TopicProvider. Throws outside one: a missing provider is a wiring bug, never a silent default. */
export function useTopic(): TopicContext {
  const topic = useContext(TopicReactContext);
  if (!topic) {
    throw new ActionableError({
      goal: 'Read the topic context (camps, prefixes, taxonomy files) in a renderer component',
      problem: 'useTopic() was called outside a TopicProvider, so there is no topic to read',
      location: 'src/renderer/topic/TopicProvider.tsx useTopic',
      nextSteps: [
        'Wrap the app root in <TopicProvider topic={BUILTIN_AI_CONTEXT}> (index.tsx does this for the app).',
        'In a component test, render through renderWithTopic from src/renderer/topic/testing.tsx.',
      ],
      code: 'topic_provider_missing',
    });
  }
  return topic;
}
