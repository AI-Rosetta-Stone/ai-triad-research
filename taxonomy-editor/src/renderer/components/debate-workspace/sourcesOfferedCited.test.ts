// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333: the offered/cited rules of docs/ux/debate-evidence-line.md, pinned.

import { describe, it, expect } from 'vitest';
import {
  attributionTitles, citedDocIds, countsOf, isIdLikeTitle, linkableInText, linkTitlesInText, offeredDocsOf, parseSourceHref, sourcesLineText, titleInText,
} from './sourcesOfferedCited';

const BLOCK = [
  '=== AVAILABLE SOURCE EVIDENCE ===',
  'Factual claims from the research corpus:',
  '  [1] "A claim."',
  '      — "Frontier AI Auditing" (2025) → Auditing',
  '  [2] "Another claim."',
  '      — "ssrn 5288815" (2025)',
  'Source document analysis:',
  '  [3] Summary (interpretive, no quote available): a point',
  '      — "The Autonomous Insider" (accelerationist, aligned)',
].join('\n');

const stage = (over: Record<string, unknown> = {}) => [{
  stage: 'evidence',
  raw_response: BLOCK,
  work_product: {
    facts: [{ doc_id: 'frontier-ai-auditing-2025' }, { doc_id: 'ssrn-5288815-2025' }],
    keyPoints: [{ doc_id: 'autonomous-insider-2026' }],
    ...over,
  },
}];

describe('offeredDocsOf (per document, title from doc_meta, else the evidence block, else the id)', () => {
  it('reads the quoted attribution titles of the block in order', () => {
    expect(attributionTitles(BLOCK)).toEqual(['Frontier AI Auditing', 'ssrn 5288815', 'The Autonomous Insider']);
  });

  it('with no doc_meta, takes titles from the block and marks an id-like one', () => {
    const docs = offeredDocsOf(stage(), undefined);
    expect(docs.map(d => [d.docId, d.title, d.titleSource, d.idLike])).toEqual([
      ['frontier-ai-auditing-2025', 'Frontier AI Auditing', 'evidence_block', false],
      ['ssrn-5288815-2025', 'ssrn 5288815', 'evidence_block', true],
      ['autonomous-insider-2026', 'The Autonomous Insider', 'evidence_block', false],
    ]);
  });

  it('doc_meta wins, and carries the URL; a non-http URL is dropped', () => {
    const docs = offeredDocsOf(stage(), {
      'frontier-ai-auditing-2025': { title: 'Frontier AI Auditing: A Plan', resolved_url: 'https://example.org/p' },
      'ssrn-5288815-2025': { title: 'Odd', resolved_url: 'javascript:alert(1)' },
    });
    expect(docs[0]).toMatchObject({ title: 'Frontier AI Auditing: A Plan', titleSource: 'doc_meta', url: 'https://example.org/p' });
    expect(docs[1].url).toBeNull();
  });

  it('counts a document once however many facts it supplies', () => {
    const docs = offeredDocsOf([{ stage: 'evidence', raw_response: '', work_product: { facts: [{ doc_id: 'a' }, { doc_id: 'a' }], keyPoints: [{ doc_id: 'a' }] } }], undefined);
    expect(docs).toHaveLength(1);
  });

  it('when the block has a different number of attribution lines than items, no block title is trusted: the id is the title', () => {
    const docs = offeredDocsOf(stage({ keyPoints: [{ doc_id: 'x' }, { doc_id: 'y' }] }), undefined);
    expect(docs.every(d => d.titleSource === 'id' && d.title === d.docId && d.idLike)).toBe(true);
  });

  it('no evidence stage, or none offered: nothing (no line)', () => {
    expect(offeredDocsOf(undefined, undefined)).toEqual([]);
    expect(offeredDocsOf([{ stage: 'draft' }], undefined)).toEqual([]);
    expect(sourcesLineText(countsOf([], []))).toBeNull();
  });
});

describe('isIdLikeTitle', () => {
  it('the id humanised, with or without the year, is id-like; a real title is not', () => {
    expect(isIdLikeTitle('ssrn 5288815', 'ssrn-5288815-2025')).toBe(true);
    expect(isIdLikeTitle('ssrn-5288815-2025', 'ssrn-5288815-2025')).toBe(true);
    expect(isIdLikeTitle('Frontier AI Auditing', 'frontier-ai-auditing-2025')).toBe(false);
  });
});

describe('titleInText (cited by title)', () => {
  it('is case-insensitive and whole-word', () => {
    expect(titleInText('Frontier AI Auditing', "The paper 'frontier ai auditing' warns")).toBe(true);
    expect(titleInText('Frontier AI Auditing', 'Frontier AI Auditings differ')).toBe(false);
    expect(titleInText('Safety Case', 'a Safety Cases list')).toBe(false);
  });
  it('treats regex metacharacters in a title literally', () => {
    expect(titleInText('AI (and) Law [2026]', 'see AI (and) Law [2026] here')).toBe(true);
    expect(titleInText('A+B tests.', 'the A+B tests. result')).toBe(true);
    expect(titleInText('A+B tests.', 'the AAB tests result')).toBe(false);
  });
  it('a markdown link target is not prose; its text is', () => {
    expect(titleInText('Frontier AI Auditing', 'see [other](https://x.org/Frontier AI Auditing)')).toBe(false);
    expect(titleInText('Frontier AI Auditing', 'see [Frontier AI Auditing](https://x.org/p)')).toBe(true);
  });
  it('a title under 5 characters never matches', () => {
    expect(titleInText('Risk', 'the Risk report')).toBe(false);
  });
});

describe('linkableInText (Design 2b: ordinary words do not become buttons)', () => {
  it('a bare multi-word title, or a bare title of 12+ characters, is linkable', () => {
    expect(linkableInText('Frontier AI Auditing', 'the Frontier AI Auditing paper')).toBe(true);
    expect(linkableInText('Interpretability', 'the Interpretability paper')).toBe(true);
  });
  it('a one-word title under 12 characters is linkable only inside quotes', () => {
    expect(linkableInText('Governance', 'good Governance matters')).toBe(false);
    expect(linkableInText('Governance', "the paper 'Governance' says")).toBe(true);
    expect(linkableInText('Safety', 'safety first')).toBe(false);
  });
  it('whole word still applies', () => {
    expect(linkableInText('Frontier AI Auditing', 'Frontier AI Auditingx')).toBe(false);
  });
});

describe('citedDocIds', () => {
  const offered = offeredDocsOf(stage(), undefined);
  it("the engine's record counts, and a title in the text counts too (the record is a floor)", () => {
    const sd = stage({ evidence_utilization: { cited_docs: [{ doc_id: 'ssrn-5288815-2025' }] } });
    expect(citedDocIds(offered, 'Frontier AI Auditing is named here', sd)).toEqual(['frontier-ai-auditing-2025', 'ssrn-5288815-2025']);
    expect(citedDocIds(offered, 'nothing named', sd)).toEqual(['ssrn-5288815-2025']);
  });
  it("a paper named by its main title (before the subtitle colon) is cited, though the engine recorded nothing (debate 220842bf)", () => {
    const sd = [{ stage: 'evidence', raw_response: '  [1] "c"\n      — "Frontier AI Auditing: Toward Rigorous Third-Party Assessment of Safety" (safetyist, aligned)', work_product: { facts: [], keyPoints: [{ doc_id: '260111699v4-2026' }], evidence_utilization: { total_docs: 1, cited_docs: [], utilization_rate: 0 } } }];
    const docs = offeredDocsOf(sd, undefined);
    expect(docs[0].title).toBe('Frontier AI Auditing: Toward Rigorous Third-Party Assessment of Safety');
    expect(citedDocIds(docs, "The paper 'Frontier AI Auditing' warns that firms shop", sd)).toEqual(['260111699v4-2026']);
    expect(linkTitlesInText("The paper 'Frontier AI Auditing' warns", docs)).toContain("'[Frontier AI Auditing](#source-doc/");
  });
  it('a one-word main title before a colon never matches by itself', () => {
    const sd = [{ stage: 'evidence', raw_response: '  [1] "c"\n      — "Safety: A Primer for Everyone" (2024)', work_product: { facts: [{ doc_id: 'd' }], keyPoints: [] } }];
    expect(citedDocIds(offeredDocsOf(sd, undefined), 'Safety matters', sd)).toEqual([]);
  });
  it('without a record, a title in the text counts; a paraphrase does not', () => {
    expect(citedDocIds(offered, "The paper 'Frontier AI Auditing' warns", stage())).toEqual(['frontier-ai-auditing-2025']);
    expect(citedDocIds(offered, 'A paper on auditing frontier models warns', stage())).toEqual([]);
  });
  it('two documents with the same title are both counted', () => {
    const dup = offeredDocsOf([{ stage: 'evidence', raw_response: '', work_product: { facts: [{ doc_id: 'a' }, { doc_id: 'b' }], keyPoints: [] } }], { a: { title: 'Same Title Here' }, b: { title: 'Same Title Here' } });
    expect(citedDocIds(dup, 'as Same Title Here shows', undefined)).toEqual(['a', 'b']);
  });
});

describe('sourcesLineText', () => {
  it('reads offered and cited, and "none cited" for zero', () => {
    expect(sourcesLineText({ offered: 5, cited: 2 })).toBe('Sources: 5 offered, 2 cited');
    expect(sourcesLineText({ offered: 5, cited: 0 })).toBe('Sources: 5 offered, none cited');
  });
});

describe('linkTitlesInText (Design 2b)', () => {
  const docs = (title: string, over: Record<string, unknown> = {}) => offeredDocsOf([{ stage: 'evidence', raw_response: '', work_product: { facts: [{ doc_id: 'd1' }], keyPoints: [] } }], { d1: { title, resolved_url: 'https://example.org/p', ...over } });
  const hrefOf = (md: string) => /\]\((#source-doc\/[^)]*)\)/.exec(md)?.[1];

  it('links a bare multi-word title and keeps the words and the quotes as written', () => {
    const out = linkTitlesInText("The paper 'Frontier AI Auditing' warns.", docs('Frontier AI Auditing'));
    expect(out.startsWith("The paper '[Frontier AI Auditing](#source-doc/")).toBe(true);
    expect(out.endsWith("') warns.") || out.endsWith(")' warns.")).toBe(true);
    expect(parseSourceHref(hrefOf(out))).toEqual({ docId: 'd1', url: 'https://example.org/p', title: 'Frontier AI Auditing', label: 'Frontier AI Auditing' });
  });
  it('links a one-word title only inside quotes', () => {
    expect(linkTitlesInText('good Governance matters', docs('Governance'))).toBe('good Governance matters');
    expect(linkTitlesInText("the paper 'Governance' says", docs('Governance'))).toContain('[Governance](#source-doc/');
  });
  it('links only the first mention, and not one inside an existing markdown link', () => {
    const twice = linkTitlesInText('Frontier AI Auditing then Frontier AI Auditing again', docs('Frontier AI Auditing'));
    expect(twice.match(/\]\(#source-doc/g)).toHaveLength(1);
    const existing = 'see [Frontier AI Auditing](https://x.org/p) here';
    expect(linkTitlesInText(existing, docs('Frontier AI Auditing'))).toBe(existing);
  });
  it('an id-like title is not linked; no documents leaves the text unchanged', () => {
    const idDocs = offeredDocsOf([{ stage: 'evidence', raw_response: '', work_product: { facts: [{ doc_id: 'ssrn-5288815-2025' }], keyPoints: [] } }], undefined);
    expect(linkTitlesInText('see ssrn-5288815-2025 here', idDocs)).toBe('see ssrn-5288815-2025 here');
    expect(linkTitlesInText('plain text', [])).toBe('plain text');
  });
  it('brackets in a title are escaped so the link stays well formed', () => {
    const out = linkTitlesInText('read AI (and) Law [2026] now', docs('AI (and) Law [2026]'));
    expect(out).toContain('[AI (and) Law \\[2026\\]](#source-doc/');
  });
});

