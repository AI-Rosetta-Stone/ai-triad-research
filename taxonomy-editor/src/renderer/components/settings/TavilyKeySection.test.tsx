// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3613: the Tavily key field saves to the 'tavily' key store, masks the input and never shows the key.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TavilyKeySection } from './TavilyKeySection';

const { mockApi } = vi.hoisted(() => ({ mockApi: { hasApiKey: vi.fn(), addApiKey: vi.fn(), openExternal: vi.fn() } }));
vi.mock('@bridge', () => ({ api: mockApi }));
const auth = vi.hoisted(() => ({ value: null as null | { anonymous: boolean } }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => auth.value }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

beforeEach(() => { vi.clearAllMocks(); mockApi.hasApiKey.mockResolvedValue(false); mockApi.addApiKey.mockResolvedValue({ count: 1 }); });

describe('TavilyKeySection', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['signed out', { anonymous: true }, false],
    ['not yet known', null, false],
    ['signed in', { anonymous: false }, true],
  ])('on the website, the field for someone %s is shown: %#', (_who, answer, shown) => {
    vi.stubEnv('VITE_TARGET', 'web');
    auth.value = answer;
    render(<TavilyKeySection refreshTrigger={0} onSaved={vi.fn()} />);
    expect(screen.queryByLabelText(/Tavily API Key/) !== null).toBe(shown);
  });

  it('saves the typed key as the tavily key, clears the field and says it is set', async () => {
    const onSaved = vi.fn();
    render(<TavilyKeySection refreshTrigger={0} onSaved={onSaved} />);
    const input = screen.getByLabelText(/Tavily API Key/) as HTMLInputElement;
    expect(input.type).toBe('password');
    await userEvent.type(input, '  tvly-test  ');
    await userEvent.click(screen.getByRole('button', { name: 'Save Tavily key' }));
    expect(mockApi.addApiKey).toHaveBeenCalledWith('tvly-test', 'tavily');
    expect(input.value).toBe('');
    expect(screen.getByText('(set)')).toBeTruthy();
    expect(onSaved).toHaveBeenCalled();
  });

  it('shows the refusal when saving fails, and keeps what was typed', async () => {
    mockApi.addApiKey.mockRejectedValue(new Error('store refused'));
    render(<TavilyKeySection refreshTrigger={0} onSaved={vi.fn()} />);
    const input = screen.getByLabelText(/Tavily API Key/) as HTMLInputElement;
    await userEvent.type(input, 'tvly-test');
    await userEvent.click(screen.getByRole('button', { name: 'Save Tavily key' }));
    expect(screen.getByText(/store refused/)).toBeTruthy();
    expect(input.value).toBe('tvly-test');
  });
});
