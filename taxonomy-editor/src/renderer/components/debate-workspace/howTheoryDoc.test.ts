// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: the Theory and Mechanisms page split at its raw anchors, and its link rewrite.
import { describe, it, expect } from 'vitest';
import theoryMd from '../../../../../docs/debate-how-theory-and-mechanisms.md?raw';
import { splitTheoryDoc, classifyTheoryLink, resolveRelative, theoryChunkDomId } from './howTheoryDoc';

const DIAGNOSTICS_IDS = ['topic-scope', 'argument-network', 'arg-strength', 'commitments', 'steelmans', 'transcript', 'convergence', 'gaps', 'pov-progression', 'reflections',
  'extraction', 'grounding', 'lineage', 'utility', 'exclusion-overview', 'emotional-register', 'adaptive', 'prompt-diff', 'fr-context'];

describe('splitTheoryDoc', () => {
  const doc = splitTheoryDoc(theoryMd);
  it('yields the 19 Diagnostics ids in page order, one chunk each', () => {
    expect(doc.chunks.map(c => c.id)).toEqual(DIAGNOSTICS_IDS);
  });
  it('keeps the story (Part 1) as the intro and no raw anchor tag in any text', () => {
    expect(doc.intro.startsWith('# Theory and Mechanisms')).toBe(true);
    expect(doc.intro).toContain('Part 1: how and why our debates work');
    expect(doc.intro).toContain('Part 2: reading each Diagnostics item');
    for (const c of doc.chunks) expect(c.markdown).not.toContain('<a id=');
    expect(doc.intro).not.toContain('<a id=');
  });
  it('gives every chunk its heading and some text', () => {
    for (const c of doc.chunks) {
      expect(c.markdown.startsWith('####')).toBe(true);
      expect(c.markdown.length).toBeGreaterThan(40);
    }
  });
  it('splits a small synthetic page the same way, CRLF included', () => {
    const d = splitTheoryDoc('# T\r\nintro\r\n<a id="a"></a>\r\n#### A\r\nbody a\r\n<a id="b"></a>\r\n#### B\r\nbody b\r\n');
    expect(d.intro).toBe('# T\r\nintro');
    expect(d.chunks.map(c => c.id)).toEqual(['a', 'b']);
    expect(d.chunks[1].markdown).toContain('body b');
  });
  it('an indented or malformed anchor is not a split point', () => {
    expect(splitTheoryDoc('x\n<a id=""></a>\ny').chunks).toEqual([]);
  });
});

describe('classifyTheoryLink', () => {
  it('resolves a link relative to docs/ (its own folder) into its public GitHub URL', () => {
    expect(classifyTheoryLink('theory-of-success.md')).toEqual({ kind: 'doc', docPath: 'docs/theory-of-success.md' });
    expect(classifyTheoryLink('./a.md')).toEqual({ kind: 'doc', docPath: 'docs/a.md' });
    expect(classifyTheoryLink('../research/comp-linguist/docs/x.md')).toEqual({ kind: 'doc', docPath: 'research/comp-linguist/docs/x.md' });
    expect(classifyTheoryLink('x.md#sec')).toEqual({ kind: 'doc', docPath: 'docs/x.md', anchor: 'sec' });
    expect(classifyTheoryLink('sub/../b.md')).toEqual({ kind: 'doc', docPath: 'docs/b.md' });
  });
  it('resolveRelative: a leading .. leaves docs/, and never climbs above the repo root', () => {
    expect(resolveRelative('docs', '../x.md')).toBe('x.md');
    expect(resolveRelative('docs', '../../x.md')).toBe('x.md');
    expect(resolveRelative('docs', 'x.md#frag')).toBe('docs/x.md#frag');
  });
  it('keeps an absolute URL and treats #x as an in-page jump', () => {
    expect(classifyTheoryLink('https://example.com/a')).toEqual({ kind: 'external', href: 'https://example.com/a' });
    expect(classifyTheoryLink('#transcript')).toEqual({ kind: 'page', id: 'transcript' });
  });
  it('only https and mailto links are live; http, javascript, data and other schemes are blocked', () => {
    expect(classifyTheoryLink('mailto:a@b.c')).toEqual({ kind: 'external', href: 'mailto:a@b.c' });
    expect(classifyTheoryLink('HTTPS://x.y/z')).toEqual({ kind: 'external', href: 'HTTPS://x.y/z' });
    for (const bad of ['http://x.y', 'javascript:alert(1)', 'data:text/html,x', 'file:///c:/x', 'vbscript:x']) expect(classifyTheoryLink(bad)).toEqual({ kind: 'blocked' });
  });
  it('every link of the real page is one of the two kinds, none relative to the file', () => {
    const hrefs = [...theoryMd.matchAll(/\]\(([^)\s]+)/g)].map(m => m[1]);
    expect(hrefs.length).toBeGreaterThan(15);
    for (const h of hrefs) {
      const l = classifyTheoryLink(h);
      if (l.kind === 'external') expect(l.href.startsWith('https://')).toBe(true);
      if (l.kind === 'doc') expect(l.docPath.startsWith('docs/') || l.docPath.startsWith('research/') || !l.docPath.includes('..')).toBe(true);
    }
  });
  it('chunk dom ids are prefixed', () => { expect(theoryChunkDomId('gaps')).toBe('how-gaps'); });
});
