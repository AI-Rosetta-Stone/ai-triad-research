// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2757 S2: the plugin colours the camp names of the topic it is given, not the AI camps.

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { remarkColorizePov, remarkColorizePovCamps, useColorizePovPlugin } from './colorizePovPlugin';
import { TopicProvider } from '../topic/TopicProvider';

const twoCampTopic = () => {
  const form = toPublicTopic(BUILTIN_AI_CONTEXT);
  const camps = form.camps.slice(0, 2).map((c, i) => ({ ...c, key: i === 0 ? 'utilities' : 'regulators', prefix: i === 0 ? 'utl' : 'reg', label: i === 0 ? 'Utilities' : 'Regulators' }));
  return createPageTopicContext('energy-policy', { ...form, camps });
};

function Probe({ text }: { text: string }) {
  const plugin = useColorizePovPlugin();
  return <Markdown remarkPlugins={[remarkGfm, plugin]}>{text}</Markdown>;
}

describe('remarkColorizePov (t/2757 S2)', () => {
  it('a fixture topic: its camp names get its colour tokens and the AI names stay plain', () => {
    const { container } = render(<TopicProvider topic={twoCampTopic()}><Probe text="Utilities and Regulators disagree; the Skeptic is not here." /></TopicProvider>);
    const spans = [...container.querySelectorAll('span.pov-name')] as HTMLElement[];
    expect(spans.map(s => s.textContent)).toEqual(['Utilities', 'Regulators']);
    expect(spans.map(s => s.style.getPropertyValue('--camp-name'))).toEqual(['var(--color-utl)', 'var(--color-reg)']);
  });

  it('the AI topic: three camps, any case, each with its token', () => {
    const { container } = render(<TopicProvider topic={BUILTIN_AI_CONTEXT}><Probe text="accelerationist, Safetyist and SKEPTIC" /></TopicProvider>);
    const spans = [...container.querySelectorAll('span.pov-name')] as HTMLElement[];
    expect(spans.map(s => s.style.getPropertyValue('--camp-name'))).toEqual(['var(--color-acc)', 'var(--color-saf)', 'var(--color-skp)']);
  });

  it('code stays plain, and a label with a regex character is matched literally', () => {
    const { container } = render(<Markdown remarkPlugins={[remarkGfm, [remarkColorizePovCamps, { camps: [{ label: 'C++ folk', prefix: 'cpp' }] }]]}>{'`C++ folk` and C++ folk'}</Markdown>);
    expect(container.querySelectorAll('span.pov-name')).toHaveLength(1);
  });

  it('the deprecated plugin still colours the AI camps with the old class', () => {
    const { container } = render(<Markdown remarkPlugins={[remarkGfm, remarkColorizePov]}>Skeptic</Markdown>);
    expect(container.querySelector('span.pov-name.pov-skp')).not.toBeNull();
  });
});
