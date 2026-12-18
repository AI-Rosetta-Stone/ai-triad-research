// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  chatToMarkdown,
  chatToText,
  chatToPrintHtml,
  chatExportFilename,
} from './chatExportFormatters';
import type { ChatExportEntry, ChatExportOptions } from './chatExportFormatters';

const FIXED_DATE = new Date('2026-07-10T14:30:00Z');

const SAMPLE_ENTRIES: ChatExportEntry[] = [
  {
    id: '1',
    timestamp: '2026-07-10T14:00:00Z',
    speaker: 'safetyist',
    content: 'We should consider the alignment problem carefully.',
    taxonomy_refs: [
      { node_id: 'saf-beliefs-217', label: 'Alignment is hard', relevance: 'high' },
      { node_id: 'saf-desires-003', relevance: 'medium' },
    ],
    metadata: { internal: true },
  },
  {
    id: '2',
    timestamp: '2026-07-10T14:05:00Z',
    speaker: 'system',
    content: 'Topic refined to alignment approaches.',
    taxonomy_refs: [],
  },
  {
    id: '3',
    timestamp: '2026-07-10T14:10:00Z',
    speaker: 'user',
    content: 'What about interpretability?',
    taxonomy_refs: [],
  },
];

const OPTIONS: ChatExportOptions = {
  title: 'Alignment Discussion',
  mode: 'brainstorm',
  pov: 'safetyist',
};

describe('chatExportFormatters', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_DATE);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('chatToMarkdown', () => {
    it('includes header with title, perspective, mode, and entry count', () => {
      const md = chatToMarkdown(SAMPLE_ENTRIES, OPTIONS);
      expect(md).toContain('# Alignment Discussion');
      expect(md).toContain('Safetyist');
      expect(md).toContain('Brainstorm');
      expect(md).toContain('3 messages');
    });

    it('renders speaker headings with timestamps', () => {
      const md = chatToMarkdown(SAMPLE_ENTRIES, OPTIONS);
      expect(md).toMatch(/### Safetyist — /);
      expect(md).toMatch(/### System — /);
      expect(md).toMatch(/### User — /);
    });

    it('includes taxonomy refs as footnotes in markdown', () => {
      const md = chatToMarkdown(SAMPLE_ENTRIES, OPTIONS);
      expect(md).toContain('> refs: saf-beliefs-217 "Alignment is hard", saf-desires-003');
    });

    it('omits refs block when entry has no refs', () => {
      const md = chatToMarkdown(SAMPLE_ENTRIES, OPTIONS);
      const systemBlock = md.split('### System')[1]?.split('###')[0] ?? '';
      expect(systemBlock).not.toContain('> refs:');
    });

    it('includes footer', () => {
      const md = chatToMarkdown(SAMPLE_ENTRIES, OPTIONS);
      expect(md).toContain('Exported from AI Triad Taxonomy Editor');
    });

    it('handles empty entries', () => {
      const md = chatToMarkdown([], OPTIONS);
      expect(md).toContain('# Alignment Discussion');
      expect(md).toContain('0 messages');
    });

    it('uses singular for 1 message', () => {
      const md = chatToMarkdown([SAMPLE_ENTRIES[0]], OPTIONS);
      expect(md).toContain('1 message');
      expect(md).not.toContain('1 messages');
    });
  });

  describe('chatToText', () => {
    it('includes header with title and entry count', () => {
      const txt = chatToText(SAMPLE_ENTRIES, OPTIONS);
      expect(txt).toContain('Alignment Discussion');
      expect(txt).toContain('3 messages');
    });

    it('renders speaker names in uppercase', () => {
      const txt = chatToText(SAMPLE_ENTRIES, OPTIONS);
      expect(txt).toMatch(/SAFETYIST \(/);
      expect(txt).toMatch(/SYSTEM \(/);
      expect(txt).toMatch(/USER \(/);
    });

    it('omits taxonomy refs (per spec §2)', () => {
      const txt = chatToText(SAMPLE_ENTRIES, OPTIONS);
      expect(txt).not.toContain('saf-beliefs-217');
      expect(txt).not.toContain('refs:');
    });

    it('omits metadata', () => {
      const txt = chatToText(SAMPLE_ENTRIES, OPTIONS);
      expect(txt).not.toContain('internal');
    });

    it('includes footer', () => {
      const txt = chatToText(SAMPLE_ENTRIES, OPTIONS);
      expect(txt).toContain('Exported from AI Triad Taxonomy Editor');
    });
  });

  describe('chatToPrintHtml', () => {
    it('produces valid HTML document', () => {
      const html = chatToPrintHtml(SAMPLE_ENTRIES, OPTIONS);
      expect(html).toContain('<!DOCTYPE html>');
      expect(html).toContain('<html>');
      expect(html).toContain('</html>');
    });

    it('includes print styles with break-inside: avoid', () => {
      const html = chatToPrintHtml(SAMPLE_ENTRIES, OPTIONS);
      expect(html).toContain('break-inside: avoid');
    });

    it('includes camp colors on speaker headings', () => {
      const html = chatToPrintHtml(SAMPLE_ENTRIES, OPTIONS);
      expect(html).toContain('color: #dc2626');
    });

    it('marks system entries with system class', () => {
      const html = chatToPrintHtml(SAMPLE_ENTRIES, OPTIONS);
      expect(html).toContain('chat-entry-system');
    });

    it('includes taxonomy refs in PDF output', () => {
      const html = chatToPrintHtml(SAMPLE_ENTRIES, OPTIONS);
      expect(html).toContain('saf-beliefs-217');
      expect(html).toContain('Alignment is hard');
    });

    it('escapes HTML in content', () => {
      const entries: ChatExportEntry[] = [{
        id: '1',
        timestamp: '2026-07-10T14:00:00Z',
        speaker: 'safetyist',
        content: 'Check <script>alert("xss")</script> this',
        taxonomy_refs: [],
      }];
      const html = chatToPrintHtml(entries, OPTIONS);
      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
    });

    it('includes header metadata', () => {
      const html = chatToPrintHtml(SAMPLE_ENTRIES, OPTIONS);
      expect(html).toContain('Safetyist');
      expect(html).toContain('Brainstorm');
      expect(html).toContain('3 messages');
    });

    it('includes footer', () => {
      const html = chatToPrintHtml(SAMPLE_ENTRIES, OPTIONS);
      expect(html).toContain('chat-export-footer');
      expect(html).toContain('Exported from AI Triad Taxonomy Editor');
    });
  });

  describe('chatToPrintHtml: markdown, links, title, no first-page gap (t/2486)', () => {
    const one = (content: string, refs: ChatExportEntry['taxonomy_refs'] = []): ChatExportEntry[] => [{ id: '1', timestamp: '2026-07-10T14:00:00Z', speaker: 'safetyist', content, taxonomy_refs: refs }];

    it('renders markdown: a heading becomes <h*>, bold and a list render, and nothing of the raw syntax stays', () => {
      const html = chatToPrintHtml(one('## Summary\n\n**Key** point\n\n- first\n- second'), OPTIONS);
      expect(html).toMatch(/<h2>Summary<\/h2>/);
      expect(html).toContain('<strong>Key</strong>');
      expect(html).toMatch(/<ul><li>first<\/li>\s*<li>second<\/li>\s*<\/ul>/);
      expect(html).not.toContain('## Summary');
    });

    it('markdown does not unescape HTML: an injected tag, an event handler and a javascript: link stay inert', () => {
      const html = chatToPrintHtml(one('<img src=x onerror=alert(1)> **b** [x](javascript:alert(1)) <script>alert(1)</script>'), OPTIONS);
      expect(html).not.toContain('<img');
      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;img');
      expect(html).not.toMatch(/href="javascript/i);
    });

    const REFS = [{ node_id: 'saf-beliefs-217', label: 'Alignment is hard', relevance: 'high' }, { node_id: 'skp-desires-003', relevance: 'low' }, { node_id: 'cc-001', relevance: 'low' }];

    it('a ref label wins over nodeTitle: with both set the output shows the label and the callback is never used for that ref (t/2486 carry-over)', () => {
      const nodeTitle = vi.fn(() => 'from-nodeTitle');
      const html = chatToPrintHtml(one('x', [{ node_id: 'saf-beliefs-217', label: 'Alignment is hard', relevance: 'high' }]), { ...OPTIONS, baseUrl: 'https://site.example/', nodeTitle });
      expect(html).toContain('saf-beliefs-217 "Alignment is hard"');
      expect(html).not.toContain('from-nodeTitle');
      expect(nodeTitle).not.toHaveBeenCalled();
    });

    it('with a baseUrl a ref is an anchor to {baseUrl}/taxonomy/{pov}/{nodeId}, with its label or the nodeTitle', () => {
      const html = chatToPrintHtml(one('x', REFS), { ...OPTIONS, baseUrl: 'https://site.example/', nodeTitle: (id) => (id === 'skp-desires-003' ? 'Measure first' : undefined) });
      expect(html).toContain('<a href="https://site.example/taxonomy/safetyist/saf-beliefs-217">saf-beliefs-217 "Alignment is hard"</a>');
      expect(html).toContain('<a href="https://site.example/taxonomy/skeptic/skp-desires-003">skp-desires-003 "Measure first"</a>');
      expect(html).toContain('cc-001'); // no camp prefix: plain text, no guessed link
      expect(html).not.toContain('taxonomy/undefined');
      expect(html).not.toMatch(/<a [^>]*cc-001/);
    });

    it('without a baseUrl, or with one that is not http(s), refs are plain text (but still titled)', () => {
      for (const baseUrl of [undefined, '', 'javascript:alert(1)', 'file:///etc', 'not a url']) {
        const html = chatToPrintHtml(one('x', REFS), { ...OPTIONS, baseUrl, nodeTitle: () => 'T' });
        expect(html, String(baseUrl)).not.toContain('<a ');
        expect(html).toContain('saf-beliefs-217');
      }
      expect(chatToPrintHtml(one('x', REFS), { ...OPTIONS, nodeTitle: () => 'T' })).toContain('skp-desires-003 "T"');
    });

    it('a node id or baseUrl with markup cannot break out of the href', () => {
      const html = chatToPrintHtml(one('x', [{ node_id: 'saf-"><script>-1', relevance: 'low' }]), { ...OPTIONS, baseUrl: 'https://site.example/a"b' });
      expect(html).not.toContain('<script>');
      expect(html).not.toMatch(/href="[^"]*"[^>]*><script/);
    });

    it('sets <title> to the chat title (escaped)', () => {
      expect(chatToPrintHtml(SAMPLE_ENTRIES, { ...OPTIONS, title: 'A & B <chat>' })).toContain('<title>A &amp; B &lt;chat&gt;</title>');
    });

    it('has no break rule that can push the first entry to page 2: entries may split, only the speaker line stays with its text', () => {
      const html = chatToPrintHtml(SAMPLE_ENTRIES, OPTIONS);
      expect(html).not.toMatch(/\.chat-entry\s*\{[^}]*break-inside:\s*avoid/);
      expect(html).not.toMatch(/break-before|page-break-before/);
      expect(html).toMatch(/\.chat-entry-speaker\s*\{[^}]*break-after:\s*avoid/);
    });

    it('uses a Unicode-safe font stack with ligatures off, and keeps non-Latin text as is', () => {
      const html = chatToPrintHtml(one('Привет — 你好 — café — ﬁne'), OPTIONS);
      expect(html).toMatch(/font-family:[^;]*'Segoe UI'[^;]*'Noto Sans'[^;]*'DejaVu Sans'[^;]*sans-serif/);
      expect(html).toContain('font-variant-ligatures: none');
      expect(html).toContain('Привет — 你好 — café');
    });
  });

  describe('chatExportFilename', () => {
    it('generates filename with chat prefix, slug, and date', () => {
      const name = chatExportFilename('Alignment Discussion', 'md');
      expect(name).toBe('chat-alignment-discussion-20260710.md');
    });

    it('handles empty title with untitled fallback', () => {
      const name = chatExportFilename('', 'txt');
      expect(name).toBe('chat-untitled-20260710.txt');
    });

    it('truncates long titles to 60 chars', () => {
      const longTitle = 'A'.repeat(100);
      const name = chatExportFilename(longTitle, 'pdf');
      const slug = name.replace('chat-', '').replace('-20260710.pdf', '');
      expect(slug.length).toBeLessThanOrEqual(60);
    });

    it('strips special characters from slug', () => {
      const name = chatExportFilename('Hello! World? <test>', 'md');
      expect(name).toBe('chat-hello-world-test-20260710.md');
    });

    it('handles all supported extensions', () => {
      expect(chatExportFilename('Test', 'md')).toMatch(/\.md$/);
      expect(chatExportFilename('Test', 'txt')).toMatch(/\.txt$/);
      expect(chatExportFilename('Test', 'pdf')).toMatch(/\.pdf$/);
    });
  });
});
