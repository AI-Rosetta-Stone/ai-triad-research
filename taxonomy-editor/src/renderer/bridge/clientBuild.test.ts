import { describe, it, expect, vi, afterEach } from 'vitest';
import { clientBuildId, withClientBuild, CLIENT_BUILD_HEADER } from './clientBuild';

describe('clientBuild (t/678)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("is 'unknown' when no build id was injected", () => {
    vi.stubGlobal('__BUILD_SHA__', '');
    expect(clientBuildId()).toBe('unknown');
  });

  it('is the first 12 header-safe characters of the build sha, nothing else', () => {
    vi.stubGlobal('__BUILD_SHA__', 'bb4bed34f0123456789abcdef');
    expect(clientBuildId()).toBe('bb4bed34f012');
    vi.stubGlobal('__BUILD_SHA__', 'a b' + String.fromCharCode(13, 10) + 'X-Evil: 1');
    expect(clientBuildId()).toBe('abX-Evil1');
  });

  it('adds the header, keeps the caller headers, and does not overwrite a caller-set value', () => {
    vi.stubGlobal('__BUILD_SHA__', 'abc123');
    const init = withClientBuild({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
    const h = new Headers(init.headers);
    expect(h.get(CLIENT_BUILD_HEADER)).toBe('abc123');
    expect(h.get('Content-Type')).toBe('application/json');
    expect(init.method).toBe('POST');
    // a plain-object header bag stays a plain object (callers and tests read it that way)
    expect(withClientBuild({ headers: { 'x-filename': 'report.pdf' } }).headers).toEqual({ 'x-filename': 'report.pdf', [CLIENT_BUILD_HEADER]: 'abc123' });
    expect(new Headers(withClientBuild({ headers: { [CLIENT_BUILD_HEADER]: 'x' } }).headers).get(CLIENT_BUILD_HEADER)).toBe('x');
  });
});
