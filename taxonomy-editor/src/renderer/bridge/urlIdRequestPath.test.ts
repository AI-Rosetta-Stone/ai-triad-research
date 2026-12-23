// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2836: a URL-keyed source id is sent as ?id= and the server's repair step (t/2835) recovers it whole.

import { describe, it, expect } from 'vitest';
import { urlIdRequestPath } from './sourceAccess';
import { normalizeUrlIdUrl } from '../../server/urlIdPath';

const URL_ID = 'https://arxiv.org//abs/2602.21012v1?x=1&y=2#frag';

describe('urlIdRequestPath (t/2836)', () => {
  it.each([
    ['/api/source-card', ''], ['/api/summaries', ''], ['/api/snapshots', ''], ['/api/source-documents', ''], ['/api/documents', '/evidence'],
  ])('%s%s: a URL id containing // and ? reaches the server intact', (base, suffix) => {
    const sent = urlIdRequestPath(base, URL_ID, suffix);
    expect(sent.split('?')[0]).toBe(`${base}${suffix}`);
    const seen = normalizeUrlIdUrl(sent).url;
    expect(seen.startsWith(`${base}/`)).toBe(true);
    expect(decodeURIComponent(seen.slice(base.length + 1, seen.length - suffix.length))).toBe(URL_ID);
  });

  it('keeps an ordinary id in the path and carries extra query parameters in both forms', () => {
    expect(urlIdRequestPath('/api/source-card', 'doc 1')).toBe('/api/source-card/doc%201');
    expect(urlIdRequestPath('/api/documents', 'd', '/evidence', 'includeRejected=1')).toBe('/api/documents/d/evidence?includeRejected=1');
    expect(normalizeUrlIdUrl(urlIdRequestPath('/api/documents', URL_ID, '/evidence', 'includeRejected=1')).url.endsWith('/evidence?includeRejected=1')).toBe(true);
  });
});
