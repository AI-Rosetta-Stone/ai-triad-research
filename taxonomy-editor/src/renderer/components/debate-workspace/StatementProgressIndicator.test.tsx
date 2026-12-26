// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3512: the progress line shows why a step is waiting, and announces only the sentence.

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  wait: null as { line: string; sentence: string } | null,
  state: { debateGenerating: 'system', debateActivity: 'Synthesizing', debateStepStartedAt: 1, debateError: null, activeDebate: { transcript: [] } },
}));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: (pick: (s: unknown) => unknown) => pick(h.state) }));
vi.mock('./useOllamaWait', () => ({ useOllamaWait: () => h.wait }));

import { StatementProgressIndicator } from './StatementProgressIndicator';

describe('StatementProgressIndicator wait line (t/3512)', () => {
  it('adds no line when there is nothing to say', () => {
    render(<StatementProgressIndicator />);
    expect(document.querySelector('.stmt-progress-sr')!.textContent).toBe('');
    expect(document.querySelector('.stmt-progress-wait')).toBeNull();
  });
  it('shows the line with its time and announces the sentence without it', () => {
    h.wait = { line: 'Still waiting for a reply from mine:7b (45 s so far).', sentence: 'Still waiting for a reply from mine:7b' };
    render(<StatementProgressIndicator />);
    expect(screen.getByText(h.wait.line)).toHaveAttribute('aria-hidden', 'true');
    expect(document.querySelector('.stmt-progress-sr')!.textContent).toBe(h.wait.sentence);
  });
});
