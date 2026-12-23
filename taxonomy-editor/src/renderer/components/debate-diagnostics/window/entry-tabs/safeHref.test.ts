// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { httpHref } from './safeHref';

describe('httpHref (t/3054)', () => {
  it('keeps http and https URLs as they are', () => {
    expect(httpHref('https://example.org/a?b=1')).toBe('https://example.org/a?b=1');
    expect(httpHref('http://example.org')).toBe('http://example.org');
  });

  it('refuses every other scheme, however it is spelt', () => {
    for (const url of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:x']) {
      expect(httpHref(url)).toBeUndefined();
    }
  });

  it('refuses a relative, protocol-relative or empty value', () => {
    for (const url of ['/api/keys', '//example.org', 'example.org', '', undefined, null]) {
      expect(httpHref(url)).toBeUndefined();
    }
  });
});
