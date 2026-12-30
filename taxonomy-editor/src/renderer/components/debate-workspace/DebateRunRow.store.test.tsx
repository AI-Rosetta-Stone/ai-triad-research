// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3774: the row reads the run from the store, and focus moves to Continue after Stop.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

const h = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: (sel: (s: unknown) => unknown) => sel(h.state) }));
vi.mock('../../navigation/runningSignal', () => ({ isRunning: () => false, subscribeRunning: () => () => {} }));

import { DebateRunRowForDebate, STOPPED_TEXT } from './DebateRunRow';

const stopDebateRun = vi.fn();
const tree = () => (
  <div>
    <DebateRunRowForDebate debateId="d1" />
    <div><button type="button" className="debate-continue-primary">Continue</button></div>
  </div>
);

beforeEach(() => { Object.assign(h.state, { runStop: null, debateGenerating: 'skeptic', debateActivity: null, stopDebateRun }); });
afterEach(cleanup);

describe('DebateRunRowForDebate', () => {
  it('says who is responding, stops, and moves focus to Continue', () => {
    const r = render(tree());
    expect(screen.getByText(/is responding/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stopDebateRun).toHaveBeenCalledOnce();
    Object.assign(h.state, { runStop: { debateId: 'd1', stopping: false }, debateGenerating: null });
    r.rerender(tree());
    expect(screen.getByRole('status').textContent).toBe(STOPPED_TEXT);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Continue' }));
  });
  it('ignores a stop of another debate', () => {
    Object.assign(h.state, { runStop: { debateId: 'other', stopping: false }, debateGenerating: null });
    render(tree());
    expect(screen.getByRole('status').textContent).toBe('');
  });
});
