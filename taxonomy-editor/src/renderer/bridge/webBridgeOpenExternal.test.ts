// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1746 (TL, #6493): the web openExternal opens http(s) in a new tab with noopener,noreferrer (no window.opener), and logs a WARN for any other scheme.
import { describe, it, expect, vi, afterEach } from 'vitest';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record, intern: (x: unknown) => x }) }));

import { api } from './web-bridge';

describe('web-bridge openExternal (t/1746)', () => {
  afterEach(() => { vi.unstubAllGlobals(); record.mockClear(); });

  it('opens an https URL in a new tab and clears its opener', async () => {
    const tab = { opener: 'x' as unknown };
    const open = vi.fn(() => tab);
    vi.stubGlobal('open', open);
    await api.openExternal('https://example.com/a?b=c');
    expect(open).toHaveBeenCalledWith('https://example.com/a?b=c', '_blank');
    expect(tab.opener).toBeNull();
  });

  it('a blocked new tab (window.open returns null) rejects, so the caller can show the link', async () => {
    vi.stubGlobal('open', vi.fn(() => null));
    await expect(api.openExternal('https://example.com/')).rejects.toThrow(/blocked/);
  });

  it('refuses javascript:, ftp: and a malformed scheme, and logs a WARN naming the scheme only', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    for (const bad of ['javascript:alert(1)', 'ftp://example.com/x', 'http//x']) await api.openExternal(bad);
    expect(open).not.toHaveBeenCalled();
    const refusals = record.mock.calls.map(c => c[0]).filter(e => /openExternal refused/.test(e.message));
    expect(refusals).toHaveLength(3);
    expect(refusals[0]).toMatchObject({ level: 'warn', component: 'web-bridge', data: { scheme: 'javascript' } });
    expect(JSON.stringify(refusals)).not.toContain('alert(1)');
  });
});
