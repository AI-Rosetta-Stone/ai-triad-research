// t/2177 S2: a request made from a page under /t/<id>/ carries the prefix at the one place the bridge calls fetch; a page with no topic is unchanged.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { __resetPageTopicForTests, pageAddress } from '../lib/siteAddress';
import { resilientFetch } from './resilience';

const OPTS = { timeoutMs: 1000, maxRetries: 0, critical: false, category: 'read' as const };

function onPage(pathname: string, target: 'web' | 'desktop'): void {
  vi.stubEnv('VITE_TARGET', target);
  vi.stubGlobal('location', { pathname });
  __resetPageTopicForTests();
}

describe('pageAddress (t/2177 S2)', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); __resetPageTopicForTests(); });

  it('leaves a path unchanged on a page with no topic', () => {
    onPage('/', 'web');
    expect(pageAddress('/api/auth/me')).toBe('/api/auth/me');
  });

  it('prefixes a path on a topic page (web build)', () => {
    onPage('/t/energy/', 'web');
    expect(pageAddress('/api/auth/me?x=1')).toBe('/t/energy/api/auth/me?x=1');
  });

  it('never reads the address in the desktop build', () => {
    onPage('/t/energy/', 'desktop');
    expect(pageAddress('/api/auth/me')).toBe('/api/auth/me');
  });

  it('leaves an absolute URL alone', () => {
    onPage('/t/energy/', 'web');
    expect(pageAddress('https://example.org/x')).toBe('https://example.org/x');
  });
});

describe('resilientFetch address (t/2177 S2)', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); __resetPageTopicForTests(); });

  it('sends the request to the topic prefixed address, once', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    onPage('/t/energy/', 'web');
    await resilientFetch('/api/taxonomy/x', {}, OPTS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/t/energy/api/taxonomy/x');
  });

  it('sends the unprefixed address on a page with no topic', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    onPage('/', 'web');
    await resilientFetch('/api/taxonomy/x', {}, OPTS);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/taxonomy/x');
  });
});
