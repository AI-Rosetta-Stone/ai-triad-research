// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3610: the command-line fact check runs on the registry's fact-check model when that model has a key.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { chooseFactCheckModel } from './factCheckModel.js';
import type { ModelRegistry } from '../ai-client/registry.js';

vi.mock('../ai-client/usageRegistry.js', () => ({ getUsage: () => ({ model: 'searcher' }) }));
vi.mock('../ai-client/registry.js', () => ({ resolveModel: (_r: unknown, model: string) => ({ backend: model === 'searcher' || model === 'gem-pro' ? 'gemini' : 'claude' }) }));

const choose = (debateModel: string, over: { explicitApiKey?: string; noKey?: boolean } = {}) => chooseFactCheckModel({
  repoRoot: '.', registry: {} as ModelRegistry, debateModel, explicitApiKey: over.explicitApiKey,
  resolveKey: () => { if (over.noKey) throw new Error('No API key for gemini'); },
});

describe('chooseFactCheckModel', () => {
  let warnings: string[];
  beforeEach(() => {
    warnings = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(s => { warnings.push(String(s)); return true; });
  });

  it('takes the fact-check model for a debate on another backend when its key is there', () => {
    expect(choose('claude-x')).toBe('searcher');
    expect(warnings).toEqual([]);
  });

  it('keeps the debate\'s model, with a WARN, when the fact-check model has no key', () => {
    expect(choose('claude-x', { noKey: true })).toBe('claude-x');
    expect(warnings.join('')).toContain('No API key for gemini');
  });

  it('never sends a key passed for another backend', () => {
    expect(choose('claude-x', { explicitApiKey: 'k' })).toBe('claude-x');
    expect(warnings.join('')).toContain('not sent to \'gemini\'');
    expect(choose('gem-pro', { explicitApiKey: 'k' })).toBe('searcher');
  });
});
