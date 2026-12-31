// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import type { DebateSession } from '@lib/debate/types';
import { useDebateStore } from '../../hooks/useDebateStore';
import { DraftTestHost } from './DraftTestHost';

const part = (over: Partial<DraftPart> = {}): DraftPart => ({ id: 'P1', title: 'Appeals', text: 'A person has 30 days to appeal.', after: '', state: 'not_started', entry_ids: [], ...over });
const draftOf = (p: DraftPart, over: Partial<DraftTest> = {}): DraftTest => ({ agenda: ['P1'], parts: [p], ai_companies: { run: 'gemini' }, ...over });
const debate = { id: 'd1', title: 'My draft', active_povers: ['accelerationist', 'safetyist', 'skeptic'], transcript: [] } as unknown as DebateSession;

const spies = () => {
  const s = { lookAtDraft: vi.fn(async () => []), debateDraftPart: vi.fn(async () => {}), debateDraftAgenda: vi.fn(async () => {}), closeDebate: vi.fn() };
  useDebateStore.setState(s);
  return s;
};

afterEach(() => { cleanup(); useDebateStore.setState({ debateError: null }); });

describe('DraftTestHost', () => {
  it('starts at the check of the parts, names the company, and asks no AI until Continue', () => {
    const s = spies();
    render(<DraftTestHost debate={debate} draft={draftOf(part())} />);
    expect(screen.getByText('Continuing sends your draft to Google Gemini, under its terms.')).toBeTruthy();
    expect(s.lookAtDraft).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Continue to the first look/ }));
    expect(s.lookAtDraft).toHaveBeenCalledTimes(1);
    expect(s.debateDraftPart).not.toHaveBeenCalled();
    expect(s.debateDraftAgenda).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /See my revised draft/ })).toBeTruthy();
  });

  it('calls a local model the author’s own Ollama server', () => {
    spies();
    render(<DraftTestHost debate={debate} draft={draftOf(part(), { ai_companies: { run: 'ollama' } })} />);
    expect(screen.getByText('Continuing sends your draft to your Ollama server.')).toBeTruthy();
  });

  it('opens on the agenda once something was read, and going back there never says nothing was sent', () => {
    const s = spies();
    render(<DraftTestHost debate={debate} draft={draftOf(part({ sort: {} }))} />);
    fireEvent.click(screen.getByRole('button', { name: /See my revised draft/ }));
    cleanup();
    render(<DraftTestHost debate={debate} draft={draftOf(part({ state: 'stopped' }))} />);
    expect(screen.queryByRole('button', { name: /Continue to the first look/ })).toBeNull();
    expect(s.lookAtDraft).not.toHaveBeenCalled();
  });

  it('shows why a run stopped', () => {
    spies();
    useDebateStore.setState({ debateError: 'The company you chose is not available.' });
    render(<DraftTestHost debate={debate} draft={draftOf(part({ sort: {} }))} />);
    expect(screen.getByRole('alert').textContent).toBe('The company you chose is not available.');
  });
});
