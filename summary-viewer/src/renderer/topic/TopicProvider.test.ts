// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1972: the provider is the renderer's one door to the topic. Rendered to a string (no DOM in this app's test setup).
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '@lib/topic/browser';
import { TopicProvider, useTopic } from './TopicProvider';

function Camps(): ReturnType<typeof createElement> {
  return createElement('span', null, useTopic().campKeys.join(','));
}

describe('TopicProvider / useTopic', () => {
  it('a component reads the context of the nearest provider', () => {
    const html = renderToStaticMarkup(createElement(TopicProvider, { topic: BUILTIN_AI_CONTEXT }, createElement(Camps)));
    expect(html).toBe(`<span>${BUILTIN_AI_CONTEXT.campKeys.join(',')}</span>`);
  });

  it('two providers hold two contexts', () => {
    const other = { ...BUILTIN_AI_CONTEXT, campKeys: ['x', 'y'] } as unknown as TopicContext;
    const html = renderToStaticMarkup(createElement('div', null,
      createElement(TopicProvider, { topic: other }, createElement(Camps)),
      createElement(TopicProvider, { topic: BUILTIN_AI_CONTEXT }, createElement(Camps))));
    expect(html).toBe(`<div><span>x,y</span><span>${BUILTIN_AI_CONTEXT.campKeys.join(',')}</span></div>`);
  });

  it('outside a provider it throws an ActionableError, never a default', () => {
    expect(() => renderToStaticMarkup(createElement(Camps))).toThrow(/outside a TopicProvider/);
  });
});
