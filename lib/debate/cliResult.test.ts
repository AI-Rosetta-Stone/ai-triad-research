// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cliDebatePath } from './cliResult.js';

const out = (body: unknown) => `progress line {not json}\n${JSON.stringify(body, null, 2)}\n`;

describe('cliDebatePath (t/3019)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the session file from the printed result, after other output', () => {
    expect(cliDebatePath(out({ success: true, files: { debate: 'C:/d/x-debate.json' } }))).toBe('C:/d/x-debate.json');
    expect(cliDebatePath(out({ success: true, files: { debate: '/d/x-debate.json' } }).replace(/\n/g, '\r\n'))).toBe('/d/x-debate.json');
  });

  it('is null when no result was printed, or it names no session file', () => {
    expect(cliDebatePath('')).toBeNull();
    expect(cliDebatePath('crashed early')).toBeNull();
    expect(cliDebatePath(out({ success: false, error: 'x' }))).toBeNull();
  });

  it('is null, with a WARN, for a truncated result', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(cliDebatePath('{\n  "success": true,\n  "files": {\n}')).toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});
