// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2a (TL ruling p/471#284 conditions 1 and 4): the document's topic binding. Unbound throws, rebind-different throws, rebind-same is
// fine, and a binding never comes from a provider.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ActionableError } from '@lib/debate/errors';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicContext, type TopicManifest } from '@lib/topic/browser';
import { bindDocumentTopic, documentTopic, resetDocumentTopicForTests } from './documentTopic';
import { TopicProvider, useTopic } from './TopicProvider';

function variantContext(): TopicContext {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'variant-topic' };
  manifest.camps = manifest.camps.slice(0, 2);
  return createTopicContext(manifest, { packRoot: '<test>' });
}

function caught(fn: () => unknown): ActionableError {
  try { fn(); } catch (err) { return err as ActionableError; }
  throw new Error('expected the call to throw');
}

describe('the document topic binding (t/1970 S2a)', () => {
  beforeEach(() => resetDocumentTopicForTests()); // the test environment binds the built-in topic (test-setup.ts); these tests start unbound
  afterEach(() => resetDocumentTopicForTests());

  it('reading before a bind throws an ActionableError that names the entry point, and never returns the built-in topic', () => {
    const err = caught(() => documentTopic());
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.code).toBe('document_topic_unbound');
    expect(err.message).toContain('before the entry point bound the document');
    expect(JSON.stringify(err.nextSteps ?? [])).toContain('src/renderer/index.tsx');
  });

  it('a bind makes the same object the document topic', () => {
    bindDocumentTopic(BUILTIN_AI_CONTEXT);
    expect(documentTopic()).toBe(BUILTIN_AI_CONTEXT);
  });

  it('binding the IDENTICAL object again is a no-op', () => {
    bindDocumentTopic(BUILTIN_AI_CONTEXT);
    expect(() => bindDocumentTopic(BUILTIN_AI_CONTEXT)).not.toThrow();
    expect(documentTopic()).toBe(BUILTIN_AI_CONTEXT);
  });

  it('a DIFFERENT object with the SAME id throws too (compared by object, not by id), and the first stays bound', () => {
    const first = variantContext();
    bindDocumentTopic(first);
    const err = caught(() => bindDocumentTopic(variantContext()));
    expect(err.code).toBe('document_topic_rebound');
    expect(documentTopic()).toBe(first);
  });

  it('binding a context with a different id throws, names both ids, and leaves the first binding alone', () => {
    bindDocumentTopic(BUILTIN_AI_CONTEXT);
    const err = caught(() => bindDocumentTopic(variantContext()));
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.code).toBe('document_topic_rebound');
    expect(err.message).toContain(`'${BUILTIN_AI_CONTEXT.id}'`);
    expect(err.message).toContain("'variant-topic'");
    expect(documentTopic()).toBe(BUILTIN_AI_CONTEXT);
  });

  it('a TopicProvider never binds: nested providers with different topics leave the document unbound', () => {
    function Probe() { return <div data-testid="p">{useTopic().id}</div>; }
    render(<TopicProvider topic={BUILTIN_AI_CONTEXT}><TopicProvider topic={variantContext()}><Probe /></TopicProvider></TopicProvider>);
    expect(screen.getByTestId('p').textContent).toBe('variant-topic');
    expect(caught(() => documentTopic()).code).toBe('document_topic_unbound');
  });

  it('the reset helper really clears the binding, so a test can bind a different context', () => {
    bindDocumentTopic(BUILTIN_AI_CONTEXT);
    resetDocumentTopicForTests();
    bindDocumentTopic(variantContext());
    expect(documentTopic().id).toBe('variant-topic');
  });

  it('the app module graph loads UNBOUND with no read: nothing reads the document topic at import time', async () => {
    resetDocumentTopicForTests();
    await expect(import('../App')).resolves.toBeTruthy();
    expect(caught(() => documentTopic()).code).toBe('document_topic_unbound');
  }, 120_000);
});
