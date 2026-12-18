// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2488: the footer of the desktop chat PDF. Pure functions; the Electron print call itself is not run here.

import { describe, expect, it } from 'vitest';
import { chatPdfFooterTemplate, chatPrintToPdfOptions, escapeFooterText } from '../chatPdfFooter.js';

describe('chatPdfFooterTemplate', () => {
  it('shows the title and Chromium\'s page number and total placeholders', () => {
    const t = chatPdfFooterTemplate('AI safety chat');
    expect(t).toContain('<span>AI safety chat</span>');
    expect(t).toContain('class="pageNumber"');
    expect(t).toContain('class="totalPages"');
    expect(t).toMatch(/Page <span class="pageNumber"><\/span> of <span class="totalPages"><\/span>/);
  });

  it('HTML-escapes the title: markup in a title is text, never an element or attribute', () => {
    const t = chatPdfFooterTemplate('<img src=x onerror=alert(1)> & "q" \'s\'');
    expect(t).not.toContain('<img');
    expect(t).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot; &#39;s&#39;');
  });

  it('cuts a long title to one line and drops control characters', () => {
    const t = chatPdfFooterTemplate('a'.repeat(300) + '\u0000\n');
    expect(t).toContain(`<span>${'a'.repeat(119)}…</span>`);
    expect(chatPdfFooterTemplate('x\ny\u0007z')).toContain('<span>x y z</span>');
  });

  it.each([undefined, null, 42, {}])('a missing or non-string title (%j) leaves the left side empty, never "undefined"', (title) => {
    const t = chatPdfFooterTemplate(title);
    expect(t).toContain('<span></span>');
    expect(t).not.toMatch(/undefined|null|\[object/);
  });
});

describe('escapeFooterText', () => { it('escapes the five characters', () => { expect(escapeFooterText(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;'); }); });

describe('chatPrintToPdfOptions', () => {
  it('turns the footer on with an empty header and keeps the page size and backgrounds', () => {
    const o = chatPrintToPdfOptions('T');
    expect(o).toMatchObject({ displayHeaderFooter: true, printBackground: true, preferCSSPageSize: true, headerTemplate: '<span></span>' });
    expect(o.footerTemplate).toContain('<span>T</span>');
  });
});
