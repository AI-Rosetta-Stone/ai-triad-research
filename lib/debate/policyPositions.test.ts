// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3267: neither summary prompt asks what a disagreement means for policy; no screen shows the answer (D-279).

import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { debateSynthesisPrompt, synthEvaluatePrompt } from './prompts/synthesis.js';

describe('the summary prompts', () => {
  it.each([
    ['evaluation', synthEvaluatePrompt(BUILTIN_AI_CONTEXT, 'T', '[]', '[]', 'policymakers')],
    ['one-shot summary', debateSynthesisPrompt(BUILTIN_AI_CONTEXT, 'T', 'transcript', true, 'policymakers')],
  ])('the %s prompt has no policy section', (_name, prompt) => {
    expect(prompt).not.toContain('policy_implications');
    expect(prompt).not.toContain('Policy implications');
    expect(prompt).not.toContain('policy_refs');
    expect(prompt).toContain('"preferences"');
  });
});
