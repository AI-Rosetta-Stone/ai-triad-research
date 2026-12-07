// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { ActionableError } from '@lib/debate/errors';
import { isStructuredOutputFailure, structuredStepStopLine } from './structuredStepFailure';

describe('structured-output failures (t/1514, PI D-71 (a))', () => {
  it('recognises the parse failure, as an ActionableError or a plain message', () => {
    const e = new ActionableError({ goal: 'g', problem: 'Cannot parse JSON after all repair attempts (strip fences). Input preview: x', location: 'l', nextSteps: ['n'] });
    expect(isStructuredOutputFailure(e)).toBe(true);
    expect(isStructuredOutputFailure(new Error('Cannot parse JSON after all repair attempts'))).toBe(true);
    expect(isStructuredOutputFailure(new Error('network boom'))).toBe(false);
    expect(isStructuredOutputFailure(new Error('Voice generation returned invalid JSON (pov=skeptic): SyntaxError'))).toBe(true); // an op-ed voice
    expect(isStructuredOutputFailure(null)).toBe(false);
  });
  it('the stop line names the model (an Ollama overlay id as its own name) and the step', () => {
    expect(structuredStepStopLine('llama3.1:8b', 'cross-response')).toBe('Debate stopped: llama3.1:8b did not return a valid cross-response. Try a larger model or another family.');
    expect(structuredStepStopLine('ollama:ab12cd34:qwen2.5:14b', 'topic synthesis')).toMatch(/^Debate stopped: qwen2\.5:14b did not return/);
  });
  it('an op-ed says Draft stopped, not Debate', () => {
    expect(structuredStepStopLine('ollama:ab12cd34:phi3', 'voice', 'draft')).toBe('Draft stopped: phi3 did not return a valid voice. Try a larger model or another family.');
  });
});
