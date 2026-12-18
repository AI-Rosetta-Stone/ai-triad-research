// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2488 (t/2485, Design): the footer of the desktop chat PDF, the chat title and "Page N of M". Passed to webContents.printToPDF with
// displayHeaderFooter: true and an EMPTY header. Chromium renders the template in its own tiny document with no page styles, so the font is set inline.
// The title is user text: it is HTML-escaped here (a title is data, never markup), and cut to a length that fits one footer line.

const MAX_TITLE_CHARS = 120;

/** HTML-escapes `s` for text content AND attribute-free template use (& < > " '). */
export function escapeFooterText(s: string): string {
  return s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));
}

/** The footer template printToPDF takes: the escaped chat title at the left, "Page N of M" at the right. */
export function chatPdfFooterTemplate(title: unknown): string {
  const raw = typeof title === 'string' ? title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
  const shown = raw.length > MAX_TITLE_CHARS ? `${raw.slice(0, MAX_TITLE_CHARS - 1)}…` : raw;
  return '<div style="width:100%;font-size:8px;font-family:Arial,Helvetica,sans-serif;color:#555;padding:0 0.5in;display:flex;justify-content:space-between">'
    + `<span>${escapeFooterText(shown)}</span>`
    + '<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>'
    + '</div>';
}

/** The printToPDF options of the chat export (header empty, footer on). Exported so a test pins them. */
export function chatPrintToPdfOptions(title: unknown): { printBackground: true; preferCSSPageSize: true; displayHeaderFooter: true; headerTemplate: string; footerTemplate: string } {
  return { printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: chatPdfFooterTemplate(title) };
}
