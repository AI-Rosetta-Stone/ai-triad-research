// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3774: the run row's states.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { DebateRunRow, STOPPED_TEXT } from './DebateRunRow';

afterEach(cleanup);

describe('DebateRunRow', () => {
  it('shows nothing with no run and no stop', () => {
    const { container } = render(<DebateRunRow running={false} stop={null} activity={null} onStop={() => {}} />);
    expect(container.textContent).toBe('');
    expect(container.querySelector('.debate-run-row, button')).toBeNull();
  });
  it('shows the activity and Stop while running', () => {
    const onStop = vi.fn();
    render(<DebateRunRow running stop={null} activity="Skeptic is responding..." onStop={onStop} />);
    expect(screen.getByText('Skeptic is responding...')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledOnce();
  });
  it('reads Stopping… and is disabled while the run is ending', () => {
    render(<DebateRunRow running stop={{ stopping: true }} activity={null} onStop={() => {}} />);
    expect((screen.getByRole('button', { name: 'Stopping…' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('keeps one status element and changes its text, so Stopped is announced', () => {
    const r = render(<DebateRunRow running stop={null} activity={null} onStop={() => {}} />);
    const status = screen.getByRole('status');
    r.rerender(<DebateRunRow running={false} stop={{ stopping: false }} activity={null} onStop={() => {}} />);
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).toBe(STOPPED_TEXT);
  });
  it('a run in progress wins over a stale stop: Stop shows, "Stopped" does not', () => {
    render(<DebateRunRow running stop={{ stopping: false }} activity={null} onStop={() => {}} />);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('');
  });
  it('says it stopped, as a status, with no button', () => {
    render(<DebateRunRow running={false} stop={{ stopping: false }} activity={null} onStop={() => {}} />);
    expect(screen.getByRole('status').textContent).toBe(STOPPED_TEXT);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
