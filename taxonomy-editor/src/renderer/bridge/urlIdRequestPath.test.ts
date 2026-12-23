// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2836: a URL-keyed source id is sent as ?id=. The exact strings below are also fed to the server's repair step in
// server/__tests__/urlIdPath.test.ts (the renderer may not import server code), so both halves are pinned to the same wire form.

import { describe, it, expect } from 'vitest';
import { urlIdRequestPath } from './sourceAccess';

const URL_ID = 'https://arxiv.org//abs/2602.21012v1?x=1&y=2#frag';
const ENC = 'https%3A%2F%2Farxiv.org%2F%2Fabs%2F2602.21012v1%3Fx%3D1%26y%3D2%23frag';

describe('urlIdRequestPath (t/2836)', () => {
  it.each([
    ['/api/source-card', ''], ['/api/summaries', ''], ['/api/snapshots', ''], ['/api/source-documents', ''], ['/api/documents', '/evidence'],
  ])('%s%s: a URL id containing // and ? goes as ?id=', (base, suffix) => {
    expect(urlIdRequestPath(base, URL_ID, suffix)).toBe(`${base}${suffix}?id=${ENC}`);
  });

  it('keeps an ordinary id in the path and carries extra query parameters in both forms', () => {
    expect(urlIdRequestPath('/api/source-card', 'doc 1')).toBe('/api/source-card/doc%201');
    expect(urlIdRequestPath('/api/documents', 'd', '/evidence', 'includeRejected=1')).toBe('/api/documents/d/evidence?includeRejected=1');
    expect(urlIdRequestPath('/api/documents', URL_ID, '/evidence', 'includeRejected=1')).toBe(`/api/documents/evidence?id=${ENC}&includeRejected=1`);
  });
});
