// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import { splitDocName, DocumentField } from './NewOpEdSource';

// t/429: the chip middle-truncates (extension stays visible) and the full name stays the accessible name.
describe('splitDocName', () => {
  it('keeps the extension and the last characters of the stem in the tail', () => {
    expect(splitDocName('quarterly-report-v3.pdf')).toEqual({ head: 'quarterly-repor', tail: 't-v3.pdf' });
  });
  it('round-trips: head + tail is always the whole name', () => {
    for (const n of ['a.pdf', 'notes', 'quarterly-report-v3.pdf', 'archive.tar.gz', '.env', 'x'.repeat(80) + '.docx', 'weird.' + 'e'.repeat(20)]) {
      const { head, tail } = splitDocName(n);
      expect(head + tail).toBe(n);
    }
  });
  it('leaves short names whole in the head', () => {
    expect(splitDocName('a.pdf')).toEqual({ head: 'a.pdf', tail: '' });
    expect(splitDocName('notes')).toEqual({ head: 'notes', tail: '' });
  });
  it('the extension boundary: up to 8 characters including the dot is an extension, 9 is not', () => {
    const ext8 = splitDocName('quarterly-report.' + 'x'.repeat(7)); // '.xxxxxxx' is 8
    expect(ext8.tail.endsWith('.xxxxxxx')).toBe(true);
    const ext9 = splitDocName('quarterly-report.' + 'x'.repeat(8)); // 9: no extension, the tail is just the last 4
    expect(ext9.tail).toBe('xxxx');
  });
  it('an overlong extension is not treated as one', () => {
    const n = 'weird.' + 'e'.repeat(20);
    expect(splitDocName(n).tail).not.toContain('weird.');
  });
});

describe('DocumentField chip name (t/429)', () => {
  const name = 'quarterly-report-final-v3.pdf';
  it('shows head and tail visually and the full name once for assistive tech and as the title', () => {
    const { container } = render(
      <DocumentField docFile={{ name, text: 'x', words: 1 }} docState="ready" docError={null} isAnonymous={false} onPick={() => {}} onRemove={() => {}} />,
    );
    const full = container.querySelector('.oped-doc-name-full');
    expect(full?.textContent).toBe(name);
    expect(container.querySelector('.oped-doc-name')?.getAttribute('title')).toBe(name);
    const head = container.querySelector('.oped-doc-name-head');
    const tail = container.querySelector('.oped-doc-name-tail');
    expect(head?.getAttribute('aria-hidden')).toBe('true');
    expect(tail?.getAttribute('aria-hidden')).toBe('true');
    expect((head?.textContent ?? '') + (tail?.textContent ?? '')).toBe(name);
    expect(tail?.textContent?.endsWith('.pdf')).toBe(true);
    expect(screen.getByRole('button', { name: `Remove ${name}` })).toBeTruthy();
  });
});
