// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, afterEach } from 'vitest';
import { ActionableError } from '@lib/debate/errors';
import { useDebateStore } from '../../useDebateStore';
import { stopLineOr } from './structuredStop';

const invalidJson = new ActionableError({ goal: 'g', problem: 'Cannot parse JSON after all repair attempts (strip fences). Input preview: <html>', location: 'l', nextSteps: ['n'] });

afterEach(() => { useDebateStore.setState({ debateModel: null } as never); });

describe('stopLineOr (t/1514, D-71 (a))', () => {
  it('names the debate\'s model and the step when the reply had no usable JSON, for every step the same way', () => {
    useDebateStore.setState({ debateModel: 'ollama:ab12cd34:llama3.1:8b' } as never);
    for (const step of ['synthesis', 'set of probing questions', 'fact check', 'choice of who responds', 'cross-response', 'topic synthesis']) {
      expect(stopLineOr(invalidJson, step, 'FALLBACK')).toBe(`Debate stopped: llama3.1:8b did not return a valid ${step}. Try a larger model or another family.`);
    }
  });
  it('never shows the validation text or a payload', () => {
    useDebateStore.setState({ debateModel: 'ollama:ab12cd34:x' } as never);
    expect(stopLineOr(invalidJson, 'synthesis', 'FALLBACK')).not.toMatch(/Cannot parse|Input preview|<html>/);
  });
  it('any other failure keeps the step\'s own wording', () => {
    expect(stopLineOr(new Error('network boom'), 'synthesis', 'Synthesis failed: network boom')).toBe('Synthesis failed: network boom');
  });
});
