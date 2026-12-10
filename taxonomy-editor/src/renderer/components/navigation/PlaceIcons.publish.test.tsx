// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804: the Share icon on a debate that is not public: click runs Share with Community and toasts the outcome; a failure toasts the reason.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const post = vi.fn();
vi.mock('../../navigation/navNotice', () => ({ postNavNotice: (t: string) => post(t) }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('@bridge', () => ({ isElectronMode: () => false, api: {} }));

import { PublishShareButton } from './PlaceIcons';

beforeEach(() => post.mockClear());

describe('PublishShareButton', () => {
  it('runs the step and toasts what it returns', async () => {
    const publish = vi.fn().mockResolvedValue('Submitted for review');
    render(<PublishShareButton publisher={{ label: 'Share with Community', unavailableReason: () => null, publish }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share with Community' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('Submitted for review'));
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('a failure toasts the reason, and a second click while sharing does nothing', async () => {
    let reject!: (e: Error) => void;
    const publish = vi.fn().mockReturnValue(new Promise<string>((_, r) => { reject = r; }));
    render(<PublishShareButton publisher={{ label: 'Share with Community', unavailableReason: () => null, publish }} />);
    const button = screen.getByRole('button', { name: 'Share with Community' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute('aria-busy', 'true');
    reject(new Error('Server said no'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('Could not share: Server said no'));
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'false'));
  });

  it('after a successful submit or publish a second click does not do it again: it says it is already done', async () => {
    const publish = vi.fn().mockResolvedValue('Published to the community');
    render(<PublishShareButton publisher={{ label: 'Share with Community', unavailableReason: () => null, publish }} />);
    const button = screen.getByRole('button', { name: 'Share with Community' });
    fireEvent.click(button);
    await waitFor(() => expect(post).toHaveBeenCalledWith('Published to the community'));
    fireEvent.click(button);
    expect(post).toHaveBeenLastCalledWith('Already published to the community');
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('a failed attempt can be retried', async () => {
    const publish = vi.fn().mockRejectedValueOnce(new Error('Server said no')).mockResolvedValueOnce('Submitted for review');
    render(<PublishShareButton publisher={{ label: 'Share with Community', unavailableReason: () => null, publish }} />);
    const button = screen.getByRole('button', { name: 'Share with Community' });
    fireEvent.click(button);
    await waitFor(() => expect(post).toHaveBeenCalledWith('Could not share: Server said no'));
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'false'));
    fireEvent.click(button);
    await waitFor(() => expect(post).toHaveBeenLastCalledWith('Submitted for review'));
    expect(publish).toHaveBeenCalledTimes(2);
  });
});
