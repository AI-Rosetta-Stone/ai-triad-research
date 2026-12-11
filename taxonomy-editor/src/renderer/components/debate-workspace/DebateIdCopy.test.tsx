// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2053: the debate id under the heading: shows the first 8 characters, copies the whole id, says so, and fails quietly with a recorded warning.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: Object.assign(() => ({}), { getState: () => ({}) }) }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: Object.assign(() => ({}), { getState: () => ({}) }) }));
vi.mock('../../hooks/useInquiryStore', () => ({ useInquiryStore: Object.assign(() => ({}), { getState: () => ({}) }) }));
vi.mock('../shared/TheoryLink', () => ({ TheoryLink: () => null }));
vi.mock('./PerspectiveCard', () => ({ PerspectiveChip: ({ children }: { children: unknown }) => <span>{children as string}</span> }));
vi.mock('../../hooks/useDebateStore/shared/guards', () => ({ isDebatePopoutWindow: () => false }));

import { DebateIdCopy, COPIED_MS } from './DebateIdCopy';
import { DebateHeader } from './DebateHeader';

const ID = '988763ae-96a7-44e9-a1a9-ff59cab5cd96';
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  record.mockClear();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('DebateIdCopy (t/2053)', () => {
  it('shows the first 8 characters and names the whole id for assistive tech', () => {
    render(<DebateIdCopy id={ID} />);
    const button = screen.getByRole('button', { name: `Copy debate ID ${ID}` });
    expect(button.textContent).toBe('ID 988763aeCopy');
    expect(button.getAttribute('title')).toBe(ID);
  });
  it('a click copies the FULL id, says Copied and announces it, then goes back after the delay', async () => {
    render(<DebateIdCopy id={ID} />);
    const button = screen.getByRole('button');
    await act(async () => { fireEvent.click(button); });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(ID);
    expect(button.textContent).toBe('ID 988763aeCopied');
    expect(document.querySelector('.debate-hdr-debateid-status')?.textContent).toBe('Debate ID copied');
    act(() => { vi.advanceTimersByTime(COPIED_MS - 1); });
    expect(button.textContent).toBe('ID 988763aeCopied');
    act(() => { vi.advanceTimersByTime(1); });
    expect(button.textContent).toBe('ID 988763aeCopy');
    expect(document.querySelector('.debate-hdr-debateid-status')?.textContent).toBe('');
  });
  it('a second click restarts the delay', async () => {
    render(<DebateIdCopy id={ID} />);
    const button = screen.getByRole('button');
    await act(async () => { fireEvent.click(button); });
    act(() => { vi.advanceTimersByTime(COPIED_MS - 100); });
    await act(async () => { fireEvent.click(button); });
    act(() => { vi.advanceTimersByTime(COPIED_MS - 100); });
    expect(button.textContent).toBe('ID 988763aeCopied');
  });
  it('a refused clipboard records a warning, keeps the button as it was and does not say Copied', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(<DebateIdCopy id={ID} />);
    await act(async () => { fireEvent.click(screen.getByRole('button')); });
    expect(screen.getByRole('button').textContent).toBe('ID 988763aeCopy');
    expect(document.querySelector('.debate-hdr-debateid-status')?.textContent).toBe('');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'debate-header', level: 'warn' }));
  });
  it('renders nothing for an empty id', () => {
    const { container } = render(<DebateIdCopy id="" />);
    expect(container.textContent).toBe('');
  });
});

describe('DebateHeader carries the id (t/2053)', () => {
  const debate = { id: ID, phase: 'closed', transcript: [], active_povers: ['accelerationist'], source_ref: null, topic: { original: 'q', refined: null, final: 'Open weights' } } as never;
  it('shows it under the title, but not in the Report\'s slim bar', () => {
    const { unmount } = render(<DebateHeader activeDebate={debate} actions={null} />);
    expect(screen.getByRole('button', { name: `Copy debate ID ${ID}` })).toBeTruthy();
    unmount();
    render(<DebateHeader activeDebate={debate} actions={null} slim />);
    expect(screen.queryByRole('button', { name: /Copy debate ID/ })).toBeNull();
  });
});
