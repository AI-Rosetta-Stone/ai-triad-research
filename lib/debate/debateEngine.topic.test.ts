// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA ruling t/2778#9): the engine takes its topic as a constructor dependency beside the taxonomy, never from the config, and refuses a topic
// that is not the one the taxonomy was loaded for. A legacy LoadedTaxonomy carries no topic id, so it is not checked.

import { describe, it, expect } from 'vitest';
import { DebateEngine } from './debateEngine.js';
import { ActionableError } from './errors.js';
import { createDefaultConfig, createMinimalTaxonomy, createMockAdapter } from './debateEngine.testHelpers.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import type { TopicTaxonomy } from './taxonomyLoader.js';
import type { TopicContext } from '../topic/browser.js';

const topicTaxonomy = (topicId: string) => ({ ...createMinimalTaxonomy(), topicId, camps: {} }) as unknown as TopicTaxonomy;

describe('DebateEngine takes the topic beside the taxonomy (t/2778)', () => {
  it('keeps the topic it is given, readable by the phases', () => {
    const engine = new DebateEngine(createDefaultConfig(), createMockAdapter(), topicTaxonomy(BUILTIN_AI_CONTEXT.id), BUILTIN_AI_CONTEXT);
    expect(engine._internal.topic).toBe(BUILTIN_AI_CONTEXT);
  });

  it('does not put the topic in the config (the config is saved into the session)', () => {
    const engine = new DebateEngine(createDefaultConfig(), createMockAdapter(), createMinimalTaxonomy(), BUILTIN_AI_CONTEXT);
    expect(Object.values(engine._internal.config)).not.toContain(BUILTIN_AI_CONTEXT);
  });

  it('refuses a topic the taxonomy was not loaded for', () => {
    const other = { ...BUILTIN_AI_CONTEXT, id: 'orchard-trade' } as TopicContext;
    const make = () => new DebateEngine(createDefaultConfig(), createMockAdapter(), topicTaxonomy(BUILTIN_AI_CONTEXT.id), other);
    expect(make).toThrow(ActionableError);
    expect(make).toThrow(`the topic context is "orchard-trade" but the taxonomy was loaded for "${BUILTIN_AI_CONTEXT.id}"`);
  });

  it('refuses a missing topic, and never falls back to the AI topic', () => {
    const make = () => new DebateEngine(createDefaultConfig(), createMockAdapter(), createMinimalTaxonomy(), undefined as unknown as TopicContext);
    expect(make).toThrow(ActionableError);
    expect(make).toThrow('no topic context was given to the debate engine');
  });

  it('accepts a legacy taxonomy, which carries no topic id, with a context of exactly the three legacy camps', () => {
    expect(() => new DebateEngine(createDefaultConfig(), createMockAdapter(), createMinimalTaxonomy(), BUILTIN_AI_CONTEXT)).not.toThrow();
  });

  it('refuses a legacy taxonomy with a context whose camps are not the three it holds (PA t/2778#14)', () => {
    const other = { ...BUILTIN_AI_CONTEXT, id: 'orchard-trade', campKeys: ['grower', 'broker', 'critic'] } as unknown as TopicContext;
    const make = () => new DebateEngine(createDefaultConfig(), createMockAdapter(), createMinimalTaxonomy(), other);
    expect(make).toThrow(ActionableError);
    expect(make).toThrow('the taxonomy has the legacy three-camp shape [accelerationist, safetyist, skeptic], but topic orchard-trade has the camps [grower, broker, critic]');
  });

  // Every field of each refusal, word for word (the CI mutation gate at 31a110d9a: the goal, location and next steps were unpinned).
  const fieldsOf = (make: () => unknown) => {
    try { make(); } catch (e) {
      const a = e as ActionableError;
      return { goal: a.goal, problem: a.problem, location: a.location, nextSteps: a.nextSteps };
    }
    throw new Error('expected a refusal');
  };

  it('the missing-topic refusal, every field', () => {
    expect(fieldsOf(() => new DebateEngine(createDefaultConfig(), createMockAdapter(), createMinimalTaxonomy(), undefined as unknown as TopicContext))).toEqual({
      goal: 'Start a debate',
      problem: 'no topic context was given to the debate engine',
      location: 'DebateEngine constructor',
      nextSteps: ['Pass the TopicContext of the topic the taxonomy was loaded for (for the built-in AI topic, BUILTIN_AI_CONTEXT)'],
    });
  });

  it('the legacy-camps refusal, every field', () => {
    const other = { ...BUILTIN_AI_CONTEXT, id: 'orchard-trade', campKeys: ['grower', 'broker', 'critic'] } as unknown as TopicContext;
    expect(fieldsOf(() => new DebateEngine(createDefaultConfig(), createMockAdapter(), createMinimalTaxonomy(), other))).toEqual({
      goal: 'Start a debate',
      problem: 'the taxonomy has the legacy three-camp shape [accelerationist, safetyist, skeptic], but topic orchard-trade has the camps [grower, broker, critic]',
      location: 'DebateEngine constructor',
      nextSteps: ['Load the taxonomy in the topic shape with the same context (loadTaxonomyIn(topic, root))'],
    });
  });

  it('the other-topic refusal, every field', () => {
    const other = { ...BUILTIN_AI_CONTEXT, id: 'orchard-trade' } as TopicContext;
    expect(fieldsOf(() => new DebateEngine(createDefaultConfig(), createMockAdapter(), topicTaxonomy(BUILTIN_AI_CONTEXT.id), other))).toEqual({
      goal: 'Start a debate',
      problem: `the topic context is "orchard-trade" but the taxonomy was loaded for "${BUILTIN_AI_CONTEXT.id}"`,
      location: 'DebateEngine constructor',
      nextSteps: ['Load the taxonomy with the same context you pass the engine (loadTaxonomyIn(topic, root))'],
    });
  });
});
