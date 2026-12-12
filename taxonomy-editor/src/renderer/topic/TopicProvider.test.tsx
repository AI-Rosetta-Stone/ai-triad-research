// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, renderHook } from '@testing-library/react';
import { ActionableError } from '@lib/debate/errors';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicContext, type TopicManifest } from '@lib/topic/browser';
import { TopicProvider, useTopic } from './TopicProvider';
import { renderWithTopic, topicWrapper } from './testing';

function variantContext(): TopicContext {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'variant-topic' };
  manifest.camps = manifest.camps.slice(0, 2);
  return createTopicContext(manifest, { packRoot: '<test>' });
}

function CampKeys({ testId }: { testId: string }) {
  const topic = useTopic();
  return <div data-testid={testId}>{topic.id}:{topic.campKeys.join(',')}</div>;
}

describe('TopicProvider / useTopic (t/1970 S0)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('the edge fill exposes the three AI camps with their ids, prefixes and node prefixes', () => {
    const { result } = renderHook(() => useTopic(), { wrapper: topicWrapper() });
    expect(result.current).toBe(BUILTIN_AI_CONTEXT);
    expect(result.current.campKeys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(result.current.camps.map((c) => c.prefix)).toEqual(['acc', 'saf', 'skp']);
    expect(result.current.camps.map((c) => c.nodePrefix)).toEqual(['acc-', 'saf-', 'skp-']);
    expect(result.current.campByPrefix('saf')?.key).toBe('safetyist');
  });

  it('keeps the built-in packRoot a sentinel, not a path', () => {
    expect(BUILTIN_AI_CONTEXT.packRoot).toBe('<built-in>');
  });

  it('two sibling providers hold two contexts and never share state', () => {
    const variant = variantContext();
    render(
      <>
        <TopicProvider topic={BUILTIN_AI_CONTEXT}><CampKeys testId="a" /></TopicProvider>
        <TopicProvider topic={variant}><CampKeys testId="b" /></TopicProvider>
      </>,
    );
    expect(screen.getByTestId('a').textContent).toBe(`${BUILTIN_AI_CONTEXT.id}:accelerationist,safetyist,skeptic`);
    expect(screen.getByTestId('b').textContent).toBe('variant-topic:accelerationist,safetyist');
  });

  it('a nested provider overrides the outer one for its subtree only', () => {
    const variant = variantContext();
    render(
      <TopicProvider topic={BUILTIN_AI_CONTEXT}>
        <CampKeys testId="outer" />
        <TopicProvider topic={variant}><CampKeys testId="inner" /></TopicProvider>
        <CampKeys testId="after" />
      </TopicProvider>,
    );
    expect(screen.getByTestId('outer').textContent).toContain('skeptic');
    expect(screen.getByTestId('inner').textContent).toBe('variant-topic:accelerationist,safetyist');
    expect(screen.getByTestId('after').textContent).toContain('skeptic');
  });

  it('useTopic outside a provider throws an ActionableError naming the fix', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let caught: unknown;
    try {
      renderHook(() => useTopic());
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ActionableError);
    const err = caught as ActionableError;
    expect(err.code).toBe('topic_provider_missing');
    expect(err.message).toContain('TopicProvider');
    expect(err.message).toContain('renderWithTopic');
  });

  it('the missing-provider error carries its exact goal, problem, location and both next steps (t/1970 S0 gate pin)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let caught: unknown;
    try {
      renderHook(() => useTopic());
    } catch (e) {
      caught = e;
    }
    const err = caught as ActionableError;
    expect(err.goal).toBe('Read the topic context (camps, prefixes, taxonomy files) in a renderer component');
    expect(err.problem).toBe('useTopic() was called outside a TopicProvider, so there is no topic to read');
    expect(err.location).toBe('src/renderer/topic/TopicProvider.tsx useTopic');
    expect(err.nextSteps).toEqual([
      'Wrap the app root in <TopicProvider topic={BUILTIN_AI_CONTEXT}> (index.tsx does this for the app).',
      'In a component test, render through renderWithTopic from src/renderer/topic/testing.tsx.',
    ]);
  });

  it('renderWithTopic fills the provider with the built-in context by default and with a given one', () => {
    renderWithTopic(<CampKeys testId="d" />);
    expect(screen.getByTestId('d').textContent).toContain(BUILTIN_AI_CONTEXT.id);
    renderWithTopic(<CampKeys testId="v" />, variantContext());
    expect(screen.getByTestId('v').textContent).toBe('variant-topic:accelerationist,safetyist');
  });
});
