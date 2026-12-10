// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812 (TL review of #6603): a failed lazy chunk is a contained error with Retry, never a crash; Retry builds a new import.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { RetryableLazy } from './RetryableLazy';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
afterEach(cleanup);

const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>;

describe('RetryableLazy', () => {
  it('shows the fallback, then the loaded component', async () => {
    const load = () => Promise.resolve({ default: Hello });
    render(<RetryableLazy section="S" load={load} fallback={<p>Loading…</p>} props={{ name: 'a' }} />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Hello a')).toBeTruthy());
  });
  it('a failed load is an alert with Retry (the app stays up); Retry imports again and shows the component', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'))
      .mockResolvedValue({ default: Hello });
    render(<RetryableLazy section="How (details)" load={load} fallback={<p>Loading…</p>} props={{ name: 'b' }} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('How (details)');
    expect(load).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Hello b')).toBeTruthy());
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('keeps failing visibly when the retry fails too', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const load = vi.fn().mockRejectedValue(new Error('gone'));
    render(<RetryableLazy section="S" load={load} fallback={null} props={{ name: 'c' }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
