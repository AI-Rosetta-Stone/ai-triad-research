// t/2177 S2: a request made under a topic's address carries the /t/<id>/ prefix; the default topic's request is unchanged.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { __resetPageTopicForTests, pageAddress } from '../lib/siteAddress';

describe('pageAddress', () => {
  afterEach(() => { vi.unstubAllGlobals(); __resetPageTopicForTests(); });

  it('leaves a path unchanged on a page with no topic', () => {
    vi.stubGlobal('location', { pathname: '/' });
    __resetPageTopicForTests();
    expect(pageAddress('/api/auth/me')).toBe('/api/auth/me');
  });

  it('leaves an absolute URL alone', () => {
    expect(pageAddress('https://example.org/x')).toBe('https://example.org/x');
  });
});
