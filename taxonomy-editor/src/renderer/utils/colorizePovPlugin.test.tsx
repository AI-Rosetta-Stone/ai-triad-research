// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2757 S2: the plugin colours the camp names of the topic it is given, not the AI camps.

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { remarkColorizePov, useColorizePovPlugin } from './colorizePovPlugin';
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

  it('the AI topic: three camps, each with its token (a capital first letter)', () => {
    const { container } = render(<TopicProvider topic={BUILTIN_AI_CONTEXT}><Probe text="Accelerationist, Safetyist and SKEPTIC" /></TopicProvider>);
    const spans = [...container.querySelectorAll('span.pov-name')] as HTMLElement[];
    expect(spans.map(s => s.style.getPropertyValue('--camp-name'))).toEqual(['var(--color-acc)', 'var(--color-saf)', 'var(--color-skp)']);
  });

  it('code stays plain, and a label with a regex character is matched literally', () => {
    const { container } = render(<Markdown remarkPlugins={[remarkGfm, [remarkColorizePov, { camps: [{ label: 'C++ folk', prefix: 'cpp' }] }]]}>{'`C++ folk` and C++ folk'}</Markdown>);
    expect(container.querySelectorAll('span.pov-name')).toHaveLength(1);
  });

  // t/2757 S2d (Design): whole words only, a plural or possessive allowed, a capital letter required, for every topic.
  const coloured = (text: string, label: string): string[] => {
    const { container } = render(<Markdown remarkPlugins={[remarkGfm, [remarkColorizePov, { camps: [{ label, prefix: 'cr' }] }]]}>{text}</Markdown>);
    return [...container.querySelectorAll('span.pov-name')].map(e => e.textContent ?? '');
  };

  it('a camp named by an ordinary word is not coloured inside a longer word', () => {
    expect(coloured('Critics and Criticism and Critical thinking', 'Critic')).toEqual(['Critics']);
    expect(coloured('Brokerage and the Broker', 'Broker')).toEqual(['Broker']);
    expect(coloured('a Grower and Growers and the Grower\'s view and Growerish', 'Grower')).toEqual(['Grower', 'Growers', 'Grower\'s']);
  });

  it('a capital letter is required: the common noun in running text stays plain', () => {
    expect(coloured('a critic said the Critic was wrong', 'Critic')).toEqual(['Critic']);
  });

  it('a label that starts with a digit, or in a caseless script, is still coloured (no capital to require)', () => {
    expect(coloured('The 3D Printers and the 3D Printers view', '3D Printers')).toEqual(['3D Printers', '3D Printers']);
    expect(coloured('הצרכנים מדברים על הצרכנים', 'הצרכנים')).toEqual(['הצרכנים', 'הצרכנים']);
  });

  it('the AI topic too: lower-case "skeptic" is plain, "Skeptic" and "Skeptics" are coloured, "Skeptical" is plain', () => {
    const { container } = render(<TopicProvider topic={BUILTIN_AI_CONTEXT}><Probe text="A skeptic, a Skeptic, the Skeptics and Skeptical views" /></TopicProvider>);
    expect([...container.querySelectorAll('span.pov-name')].map(e => e.textContent)).toEqual(['Skeptic', 'Skeptics']);
  });
});
