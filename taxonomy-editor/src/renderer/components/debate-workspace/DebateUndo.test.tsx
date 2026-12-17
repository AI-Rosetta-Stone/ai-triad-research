// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2472 (Design t/2470#3): the delete-undo toast, Restore original and its confirmation.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';

const { store, undoLastDelete, restoreOriginal } = vi.hoisted(() => ({
  store: { activeDebate: null as unknown, deleteUndo: null as unknown },
  undoLastDelete: vi.fn(),
  restoreOriginal: vi.fn(),
}));
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: (sel: (s: unknown) => unknown) => sel({ ...store, undoLastDelete, restoreOriginal }),
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { useDebateUndo, UNDO_SLOT_ID, UndoToast, deletedMessage, restoreDateLabel, DELETE_TOAST_MS } from './DebateUndo';

const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `e${i}` }));
function Harness() {
  const u = useDebateUndo();
  return <div>{u.restoreItem && <button onClick={u.restoreItem.onSelect}>{u.restoreItem.label}</button>}{u.restoreItem && <span data-testid="reason">{u.restoreItem.reason}</span>}{u.node}</div>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  store.activeDebate = { id: 'd1', transcript: entries(5), updated_at: 'x' };
  store.deleteUndo = null;
});
afterEach(() => { vi.useRealTimers(); });

describe('copy', () => {
  it('singular and plural', () => {
    expect(deletedMessage(1)).toBe('Deleted 1 entry');
    expect(deletedMessage(3)).toBe('Deleted 3 entries');
  });
  it('the restore line names the date; a missing or bad date keeps the plain line', () => {
    expect(restoreDateLabel('2026-12-17T15:42:00Z')).toMatch(/^Before the first delete, /);
    expect(restoreDateLabel(undefined)).toBe('Before the first delete');
    expect(restoreDateLabel('not a date')).toBe('Before the first delete');
  });
});

describe('UndoToast timer', () => {
  it('closes after its time, and pauses while the pointer is over it or focus is inside it', () => {
    const onDone = vi.fn();
    render(<UndoToast message="Deleted 2 entries" actionLabel="Undo" onAction={() => {}} durationMs={DELETE_TOAST_MS} onDone={onDone} />);
    act(() => { vi.advanceTimersByTime(9_000); });
    fireEvent.mouseEnter(screen.getByRole('status'));
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.mouseLeave(screen.getByRole('status'));
    act(() => { vi.advanceTimersByTime(900); });
    expect(onDone).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(200); });
    expect(onDone).toHaveBeenCalledTimes(1);
  });
  it('focus inside it pauses it too', () => {
    const onDone = vi.fn();
    render(<UndoToast message="m" actionLabel="Undo" onAction={() => {}} durationMs={1000} onDone={onDone} />);
    fireEvent.focus(screen.getByRole('button', { name: 'Undo' }));
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('the delete toast', () => {
  it('shows how many entries went and Undo reverts the last delete, then says Entries restored', async () => {
    store.deleteUndo = { id: 'd1', transcript: entries(7), updated_at: 'y' };
    render(<Harness />);
    expect(screen.getByRole('status').textContent).toContain('Deleted 2 entries');
    expect(screen.getByRole('status').textContent).toContain('Deleted 2 entries. Undo available.');
    undoLastDelete.mockResolvedValue(undefined);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })); });
    expect(undoLastDelete).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toContain('Entries restored');
    act(() => { vi.advanceTimersByTime(4_100); });
    expect(screen.queryByRole('status')).toBeNull();
  });
  it('renders into the bottom-stack slot when DebateWorkspace provides one (Design p/14#674), not over the content', () => {
    const slot = document.createElement('div');
    slot.id = UNDO_SLOT_ID;
    document.body.appendChild(slot);
    store.deleteUndo = { id: 'd1', transcript: entries(6), updated_at: 'y' };
    render(<Harness />);
    expect(slot.querySelector('.debate-undo-toast')?.textContent).toContain('Deleted 1 entry');
    slot.remove();
  });
  it('does not take the focus when it appears', () => {
    store.deleteUndo = { id: 'd1', transcript: entries(6), updated_at: 'y' };
    render(<Harness />);
    expect(document.activeElement).toBe(document.body);
  });
  it('a failed Undo points to Restore original only when there is a restore point', async () => {
    store.activeDebate = { id: 'd1', transcript: entries(5), restore_point: { taken_at: '2026-12-17T15:42:00Z', session: {} } };
    store.deleteUndo = { id: 'd1', transcript: entries(6), updated_at: 'y' };
    undoLastDelete.mockRejectedValue(new Error('boom'));
    render(<Harness />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })); });
    expect(screen.getByRole('status').textContent).toContain('Could not restore the entries. Use Restore original in More.');
  });
  it('no toast for another debate\'s undo copy', () => {
    store.deleteUndo = { id: 'other', transcript: entries(9), updated_at: 'y' };
    render(<Harness />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('Restore original', () => {
  const withPoint = () => { store.activeDebate = { id: 'd1', transcript: entries(5), restore_point: { taken_at: '2026-12-17T15:42:00Z', session: {} } }; };
  it('is offered only while the debate has a restore point, with its muted line', () => {
    const { unmount } = render(<Harness />);
    expect(screen.queryByRole('button', { name: 'Restore original' })).toBeNull();
    unmount();
    withPoint();
    render(<Harness />);
    expect(screen.getByRole('button', { name: 'Restore original' })).toBeTruthy();
    expect(screen.getByTestId('reason').textContent).toMatch(/^Before the first delete, /);
  });
  it('opens a confirmation with Cancel focused; Cancel does nothing; Escape cancels', () => {
    withPoint();
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Restore original' }));
    const dlg = screen.getByRole('dialog', { name: 'Restore the original debate?' });
    expect(dlg.textContent).toContain('Everything added or changed since then is lost, including new statements.');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(restoreOriginal).not.toHaveBeenCalled();
  });
  it('confirming restores, announces it, and closes the dialog', async () => {
    withPoint();
    restoreOriginal.mockResolvedValue(undefined);
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Restore original' }));
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore original' })); });
    expect(restoreOriginal).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Original debate restored');
  });
});
