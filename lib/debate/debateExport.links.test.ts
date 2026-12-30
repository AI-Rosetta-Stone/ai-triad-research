// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';

import { markdownToHtml } from './debateExport.js';

const link = (url: string): string => `<a href="${url}">${url}</a>`;

describe('links in HTML and PDF exports (t/3773)', () => {
  it('makes a web address clickable and leaves its punctuation outside', () => {
    expect(markdownToHtml('- A title | https://a.org/x_y*z*?a=1&b=2.')).toContain(`${link('https://a.org/x_y*z*?a=1&amp;b=2')}.`);
    expect(markdownToHtml('(see https://a.org/w/AI_(x)).')).toContain(`(see ${link('https://a.org/w/AI_(x)')}).`);
    expect(markdownToHtml('**https://a.org/b** <https://a.org/c>')).toContain(`<strong>${link('https://a.org/b')}</strong> &lt;${link('https://a.org/c')}&gt;`);
  });

  it('never lets an address leave the href, and links no other scheme', () => {
    expect(markdownToHtml('https://a.org/"onmouseover="x')).toContain(`${link('https://a.org/')}"onmouseover="x`);
    expect(markdownToHtml('javascript:alert(1) file:///c')).not.toContain('<a ');
  });
});
