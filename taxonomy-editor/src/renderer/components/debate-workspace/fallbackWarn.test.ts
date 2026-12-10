// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (TL review of #6527, docs/error-handling.md): a fallback writes a console WARN and records a warn-level system.error.
import { describe, it, expect, vi, afterEach } from 'vitest';

const record = vi.hoisted(() => vi.fn());
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
import { warnFallback } from './fallbackWarn';

afterEach(() => { record.mockClear(); vi.restoreAllMocks(); });

describe('warnFallback', () => {
  it('warns on the console with the component and message, and records one warn-level system.error', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    warnFallback('someComponent', 'SomeName', 'something fell back');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('someComponent');
    expect(String(warn.mock.calls[0][0])).toContain('something fell back');
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({
      type: 'system.error', component: 'someComponent', level: 'warn', message: 'something fell back',
      error: { name: 'SomeName', message: 'something fell back' },
    });
  });
});
