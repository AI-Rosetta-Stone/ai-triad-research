// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3887: how the key line names one company, and several (Design's words).

import { cleanup, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';

const remedy = vi.hoisted(() => ({ companies: '' }));
vi.mock('../../bridge/draftModel', () => ({
  draftOffLine: () => 'Off.',
  draftModelRemedy: () => ({ kind: 'key', companies: remedy.companies }),
  draftModelOff: () => true, draftUntestedNote: () => undefined, existingDraftRemedy: () => undefined,
}));

const { DraftModelLine } = await import('./DraftModelLine');

afterEach(cleanup);

describe('the key line', () => {
  it.each([
    ['Anthropic Claude', 'To use it, add an Anthropic Claude key.'],
    ['Google Gemini', 'To use it, add a Google Gemini key.'],
    ['Anthropic Claude, Google Gemini or OpenAI', 'To use it, add a key for one of these: Anthropic Claude, Google Gemini or OpenAI.'],
  ])('%s', (companies, line) => {
    remedy.companies = companies;
    render(<DraftModelLine model="m" hasKey={{}} />);
    expect(screen.getByRole('status').textContent).toContain(line);
    expect(screen.getByRole('button', { name: 'Add a key' }).className).toContain('ndd-draft-add-key');
  });
});
