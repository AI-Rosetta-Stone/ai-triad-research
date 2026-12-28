// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 (step 1, characterization before the split): runTurnPipeline's post-draft steps as they are on main, one describe per
// step so each can become one function (Debate Engine p/396#77): the readability edit and the assumptions extraction (the two
// LLM steps), the paragraph auto-split, the citation scrub, the linkification, the evidence citation verification, the
// ungrounded-claims detection, the citation validation and resolution diagnostics, and the postDraft diagnostics entry.
// The readability edit pass is mocked so its call and its result can be pinned; every other step runs for real, and expected
// values come from the same library calls the step makes.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  records: [] as Array<Record<string, unknown>>,
  edit: null as null | ((statement: string) => { statement: string; editing_meta: unknown }),
}));
vi.mock('../../flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as Record<string, unknown>); } }),
}));
vi.mock('./readabilityEditPass.js', () => ({
  runReadabilityEditPass: vi.fn(async (statement: string) => (h.edit ? h.edit(statement) : { statement, editing_meta: { edited: false } })),
}));

import { runTurnPipeline } from '../turnPipeline.js';
import type { TurnPipelineInput, StageGenerateFn } from '../turnPipeline.js';
import { AUTO_SPLIT_MIN_WORDS } from './runTurn.js';
import { runReadabilityEditPass } from './readabilityEditPass.js';
import { assumptionsExtractionPrompt } from '../prompts.js';
import { splitIntoParagraphs } from './repair.js';
import { linkifyEvidenceCitations, type SourceEvidenceIndex, type DocMetaMap } from '../evidenceFromSummaries.js';
import { buildCitationBank, scrubCitations, validateCitationsAgainstBank, extractCitationMatches } from '../citationResolution.js';
import { makeBaseInput as harnessBaseInput, makeGenerate, VALID_PLAN, SPECIFIC_DRAFT, ABSTRACT_DRAFT } from './__tests__/testHarness.js';

/** The harness input with the ids this file's plans target marked known: with none known the plan's target_nodes are dropped (fail closed, t/2331). */
const makeBaseInput = (overrides?: Partial<TurnPipelineInput>): TurnPipelineInput => harnessBaseInput({ availablePovNodeIds: ['acc-beliefs-001', 'acc-desires-002'], ...overrides });


const NODE = 'acc-beliefs-001';
type Calls = { mock: { calls: unknown[][] } };
type Diag = Record<string, unknown> & { stage: string; work_product: Record<string, unknown> };

const fact = (doc: string, claim: string) => ({ claim, label: 'F', doc_id: doc, specificity: 'precise' });
const kp = (doc: string, point: string, verbatim: unknown = 'quoted words') => ({ stance: 'supports', pov: 'accelerationist', point, verbatim, doc_id: doc });
const INDEX: SourceEvidenceIndex = {
  [NODE]: {
    facts: [fact('alpha-report-2024', 'Training compute doubled every six months between 2018 and 2023'), fact('doc-b', 'Open-weight releases cut inference prices by eighty percent')],
    keyPoints: [kp('doc-c', 'Openness speeds diffusion of safety tooling')],
  },
};
const TITLES = { 'alpha-report-2024': 'Alpha Report', 'doc-b': { title: 'Beta Study On Compute Markets', resolved_url: 'https://example.org/beta' }, 'doc-c': 'Gamma Brief' } as unknown as TurnPipelineInput['docTitles'];
const docMetaOf = (titles: TurnPipelineInput['docTitles']): DocMetaMap => {
  const m: DocMetaMap = {};
  for (const [id, e] of Object.entries(titles ?? {})) m[id] = typeof e === 'string' ? { title: e } : (e as DocMetaMap[string]);
  return m;
};

/** A generate that answers every draft call with `drafts` in turn (the last one repeats), and the plan with `targets`. */
function genWith(drafts: unknown[], overrides: [string, string][] = [], targets: string[] = [NODE]): StageGenerateFn {
  const base = makeGenerate([...overrides, ['plan', JSON.stringify({ ...VALID_PLAN, target_nodes: targets })]]);
  let i = 0;
  return vi.fn(async (prompt: string, model: string, options: unknown, label: string) => {
    if (label.endsWith(' draft')) return JSON.stringify(drafts[Math.min(i++, drafts.length - 1)]);
    return (base as unknown as (...a: unknown[]) => Promise<string>)(prompt, model, options, label);
  }) as unknown as StageGenerateFn;
}
const withStatement = (statement: string, extra: Record<string, unknown> = {}) => ({ ...SPECIFIC_DRAFT, statement, ...extra });
const callsFor = (gen: StageGenerateFn, suffix: string): unknown[][] => (gen as unknown as Calls).mock.calls.filter((c) => String(c[3]).endsWith(suffix));
const diags = (r: Awaited<ReturnType<typeof runTurnPipeline>>, stage: string) => r.stage_diagnostics.filter((d) => d.stage === stage) as unknown as Diag[];
const postDraft = (r: Awaited<ReturnType<typeof runTurnPipeline>>) => diags(r, 'postDraft')[0].work_product;
const evidenceWp = (r: Awaited<ReturnType<typeof runTurnPipeline>>) => diags(r, 'evidence')[0].work_product;
const recs = (type: string) => h.records.filter((r) => r.type === type);
const logs = (): string[] => (console.log as unknown as Calls).mock.calls.map((c) => String(c[0]));
const warns = (): string[] => (console.warn as unknown as Calls).mock.calls.map((c) => String(c[0]));
const words = (n: number, w = 'word') => Array.from({ length: n }, () => w).join(' ');

beforeEach(() => {
  h.records.length = 0;
  h.edit = null;
  vi.mocked(runReadabilityEditPass).mockClear();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('runTurnPipeline post-draft: the readability edit (LLM step 1)', () => {
  it('reports progress, edits the statement with (statement, audience, generate, model, label) and keeps its editing_meta', async () => {
    const stmt = 'Proportionate rules beat blanket bans, and the record shows it.';
    h.edit = (s) => ({ statement: `EDITED: ${s}`, editing_meta: { edited: true, fk_before: 12, fk_after: 9 } });
    const gen = genWith([withStatement(stmt)]);
    const onProgress = vi.fn();
    const result = await runTurnPipeline(makeBaseInput({ audience: 'policymakers' } as Partial<TurnPipelineInput>), gen, onProgress);
    expect(vi.mocked(runReadabilityEditPass).mock.calls).toEqual([[stmt, 'policymakers', gen, 'test-model', 'Accelerationist', false, undefined]]); // t/2342: the sixth argument: keep a lead-in (false: no lead-in nodes); t/3624: the seventh: the sources given (none here)
    expect(result.draft.statement).toBe(`EDITED: ${stmt}`);
    expect(result.editing_meta).toEqual({ edited: true, fk_before: 12, fk_after: 9 });
    expect(onProgress).toHaveBeenCalledWith('postDraft', 'Accelerationist post-processing draft...', expect.objectContaining({ step: expect.any(Number), total: expect.any(Number) }));
  });

  it('an empty statement skips both LLM steps and leaves editing_meta unset', async () => {
    const gen = genWith([withStatement('')]);
    const result = await runTurnPipeline(makeBaseInput(), gen);
    expect(runReadabilityEditPass).not.toHaveBeenCalled();
    expect(callsFor(gen, ' assumptions')).toEqual([]);
    expect(result.editing_meta).toBeUndefined();
  });
});

describe('runTurnPipeline post-draft: the assumptions extraction (LLM step 2)', () => {
  const KA = [{ assumption: 'Compliance costs stay flat', if_wrong: 'Small firms exit' }];

  it('asks with assumptionsExtractionPrompt(the edited statement), the turn model, temperature 0, and keeps the assumptions', async () => {
    h.edit = (s) => ({ statement: `${s} Edited.`, editing_meta: {} });
    const gen = genWith([withStatement('Proportionate rules beat blanket bans.')], [['assumptions', JSON.stringify({ key_assumptions: KA })]]);
    const result = await runTurnPipeline(makeBaseInput(), gen);
    expect(callsFor(gen, ' assumptions')).toEqual([[assumptionsExtractionPrompt('Proportionate rules beat blanket bans. Edited.'), 'test-model', { temperature: 0 }, 'Accelerationist assumptions']]);
    expect(result.draft.key_assumptions).toEqual(KA);
  });

  it('an empty list, or a reply that is not JSON, adds no assumptions; the parse failure is recorded for the postDraft stage', async () => {
    const empty = await runTurnPipeline(makeBaseInput(), genWith([withStatement('Proportionate rules work.')], [['assumptions', '{"key_assumptions": []}']]));
    expect(empty.draft.key_assumptions).toBeUndefined();
    const bad = await runTurnPipeline(makeBaseInput(), genWith([withStatement('Proportionate rules work.')], [['assumptions', 'not json at all']]));
    expect(bad.draft.key_assumptions).toBeUndefined();
    expect(recs('system.error').some((r) => r.message === 'postDraft stage JSON parse failed')).toBe(true);
  });

  it('a draft that already has assumptions is not asked again', async () => {
    const gen = genWith([withStatement('Proportionate rules work.', { key_assumptions: KA })], [['assumptions', JSON.stringify({ key_assumptions: [{ assumption: 'x', if_wrong: 'y' }] })]]);
    const result = await runTurnPipeline(makeBaseInput(), gen);
    expect(callsFor(gen, ' assumptions')).toEqual([]);
    expect(result.draft.key_assumptions).toEqual(KA);
  });

  it('a failing call records an ai.error WARN and the turn goes on', async () => {
    const base = genWith([withStatement('Proportionate rules work.')]);
    const gen = vi.fn(async (p: string, m: string, o: unknown, l: string) => {
      if (l.endsWith(' assumptions')) throw new Error('assumptions down');
      return (base as unknown as (...a: unknown[]) => Promise<string>)(p, m, o, l);
    }) as unknown as StageGenerateFn;
    const result = await runTurnPipeline(makeBaseInput({ debate_id: 'deb-9' } as Partial<TurnPipelineInput>), gen);
    expect(recs('ai.error')).toEqual([expect.objectContaining({
      type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: 'deb-9', message: 'Post-draft assumptions extraction failed',
      error: expect.objectContaining({ name: 'Error', message: 'Error: assumptions down' }),
    })]);
    expect(result.draft.key_assumptions).toBeUndefined();
    expect(diags(result, 'postDraft')).toHaveLength(1);
  });
});

describe('runTurnPipeline post-draft: the paragraph auto-split', () => {
  const sentence = (i: number) => `Sentence number ${i} carries ${words(6, 'more')} weight.`;
  const long = (n: number) => Array.from({ length: n }, (_, i) => sentence(i + 1)).join(' ');

  it(`a one-block statement over ${AUTO_SPLIT_MIN_WORDS} words but not over 150 is split without the unparagraphed WARN`, async () => {
    const stmt = long(12);
    const n = stmt.trim().split(/\s+/).length;
    expect(n).toBeGreaterThan(AUTO_SPLIT_MIN_WORDS);
    expect(n).toBeLessThanOrEqual(150);
    const result = await runTurnPipeline(makeBaseInput(), genWith([withStatement(stmt)]));
    expect(result.draft.statement).toBe(splitIntoParagraphs(stmt));
    expect(result.draft.statement).not.toBe(stmt);
    expect(warns().some((w) => w.includes('has no blank line'))).toBe(false);
  });

  it('a one-block statement over 150 words warns, is split, recorded and logged', async () => {
    const stmt = long(15);
    const n = stmt.trim().split(/\s+/).length;
    expect(n).toBeGreaterThan(150);
    const split = splitIntoParagraphs(stmt);
    expect(split).not.toBe(stmt);
    const paras = split.split(/\n\s*\n/).length;
    const result = await runTurnPipeline(makeBaseInput(), genWith([withStatement(stmt)]));
    expect(result.draft.statement).toBe(split);
    expect(warns()).toContain(`[pipeline] Statement of ${n} words has no blank line (one unbroken block) from Accelerationist`);
    expect(recs('turn.repair').filter((r) => String(r.message).startsWith('Auto-split'))).toEqual([{
      type: 'turn.repair', component: 'turn-pipeline', level: 'info', speaker: 'Accelerationist',
      message: `Auto-split single paragraph into ${paras} paragraphs`, data: { original_length: split.length, paragraph_count: paras },
    }]);
    expect(logs()).toContain(`[pipeline] Auto-split single paragraph into ${paras} paragraphs`);
    expect(postDraft(result)).toMatchObject({ auto_split: true, auto_split_paragraphs: paras });
  });

  it(`exactly ${AUTO_SPLIT_MIN_WORDS} words, or a statement that already has a blank line, is left alone and does not warn`, async () => {
    const exact = words(AUTO_SPLIT_MIN_WORDS, 'Word.');
    const withBreak = `${long(7)}\n\n${long(7)}`;
    for (const stmt of [exact, withBreak]) {
      (console.warn as unknown as { mockClear: () => void }).mockClear();
      const result = await runTurnPipeline(makeBaseInput(), genWith([withStatement(stmt)]));
      expect(result.draft.statement).toBe(stmt);
      expect(warns().some((w) => w.includes('has no blank line'))).toBe(false);
      expect(postDraft(result)).toMatchObject({ auto_split: false, auto_split_paragraphs: 0 });
    }
  });

  it('a long block the splitter cannot break still warns, but records no split', async () => {
    const stmt = `${words(160)} end.`;
    expect(splitIntoParagraphs(stmt)).toBe(stmt);
    const result = await runTurnPipeline(makeBaseInput(), genWith([withStatement(stmt)]));
    expect(result.draft.statement).toBe(stmt);
    expect(warns().some((w) => w.includes('has no blank line'))).toBe(true);
    expect(recs('turn.repair').some((r) => String(r.message).startsWith('Auto-split'))).toBe(false);
    expect(postDraft(result)).toMatchObject({ auto_split: false, auto_split_paragraphs: 0 });
  });
});

describe('runTurnPipeline post-draft: the citation scrub', () => {
  const stmt = 'Line one cites arXiv:2301.01234 as its basis.\nLine two is clean.\nSee https://fake.example.com/paper for more.';

  it('removes citations not in the bank, logs them, and records the scrub on both diagnostics', async () => {
    const bank = buildCitationBank(INDEX, docMetaOf(TITLES), undefined);
    const scrub = scrubCitations(stmt, bank);
    expect(scrub.removed.length).toBe(2);
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES }), genWith([withStatement(stmt)]));
    expect(result.draft.statement).toBe(scrub.cleanedDraft);
    expect(logs()).toContain(`[pipeline] Citation scrub: removed 2 fabricated citation(s): ${scrub.removed.join(', ')}`);
    expect(postDraft(result)).toMatchObject({ citations_scrubbed: 2, scrubbed_citations: scrub.removed });
    const cr = diags(result, 'draft').at(-1)!.citation_resolution as Record<string, unknown>;
    expect(cr).toMatchObject({ citations_extracted: 2, citations_matched: 0, citations_fabricated: 2, fabrications: scrub.fabrications, scrub_original: stmt });
    const orig = stmt.split('\n');
    const cleaned = scrub.cleanedDraft.split('\n');
    expect(cr.scrub_diff).toEqual({
      lines_removed: Math.max(0, orig.length - cleaned.length),
      lines_modified: orig.filter((l, i) => i < cleaned.length && l !== cleaned[i]).length,
      original_length: stmt.length, cleaned_length: scrub.cleanedDraft.length,
    });
  });

  it('the draft JSON sent on to CITE is the scrubbed statement, before linkification', async () => {
    const s = 'The Beta Study On Compute Markets backs this, unlike arXiv:2301.01234 claims.';
    const gen = genWith([withStatement(s)]);
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES }), gen);
    const bank = buildCitationBank(INDEX, docMetaOf(TITLES), undefined);
    const scrubbed = scrubCitations(s, bank).cleanedDraft;
    expect(result.draft.statement).toBe(linkifyEvidenceCitations(scrubbed, TITLES));
    expect(result.draft.statement).toContain('](https://example.org/beta)');
    const citePrompt = String(callsFor(gen, ' cite')[0][0]);
    expect(citePrompt).toContain(scrubbed);
    expect(citePrompt).not.toContain('](https://example.org/beta)');
  });

  it('a clean statement, or no bank, scrubs nothing and records no scrub diff', async () => {
    const clean = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES }), genWith([withStatement('A clean claim about Alpha Report findings.')]));
    expect(postDraft(clean)).toMatchObject({ citations_scrubbed: 0, scrubbed_citations: [] });
    const cr = diags(clean, 'draft').at(-1)!.citation_resolution as Record<string, unknown>;
    expect(cr).not.toHaveProperty('scrub_diff');
    expect(cr).not.toHaveProperty('scrub_original');
    const noBank = await runTurnPipeline(makeBaseInput(), genWith([withStatement(stmt)]));
    expect(noBank.draft.statement).toBe(stmt);
    expect(diags(noBank, 'draft').every((d) => !('citation_resolution' in d))).toBe(true);
    expect(logs().some((l) => l.startsWith('[pipeline] Citation scrub:'))).toBe(false);
  });
});

describe('runTurnPipeline post-draft: linkification', () => {
  it('links titles that have a resolved url (links_added 1); without a match, or without titles, nothing changes', async () => {
    const s = 'The Beta Study On Compute Markets backs proportionate rules.';
    const linked = await runTurnPipeline(makeBaseInput({ docTitles: TITLES }), genWith([withStatement(s)]));
    expect(linked.draft.statement).toBe(linkifyEvidenceCitations(s, TITLES));
    expect(linked.draft.statement).not.toBe(s);
    expect(postDraft(linked).links_added).toBe(1);
    const unmatched = await runTurnPipeline(makeBaseInput({ docTitles: TITLES }), genWith([withStatement('Nothing cited here at all.')]));
    expect(postDraft(unmatched).links_added).toBe(0);
    const none = await runTurnPipeline(makeBaseInput(), genWith([withStatement(s)]));
    expect(none.draft.statement).toBe(s);
    expect(postDraft(none).links_added).toBe(0);
  });
});

describe('runTurnPipeline post-draft: evidence citation verification', () => {
  const FIVE: SourceEvidenceIndex = {
    [NODE]: {
      facts: [
        fact('beta-study', 'Open-weight releases cut inference prices by eighty percent'),
        fact('doc-c', 'Chip export controls reduced data-centre build-outs in three regions'),
        fact('alpha-report-2024', 'Training compute doubled every six months between 2018 and 2023'),
      ],
      keyPoints: [kp('zz-q9', 'Concentrated labs slow independent auditing'), kp('yy-r8', 'Early deployment surfaces failure modes sooner')],
    },
  };
  const FIVE_TITLES = {
    'beta-study': { title: 'Beta Study On Compute Markets', resolved_url: 'https://example.org/beta', provenance_label: 'peer-reviewed' },
    'doc-c': 'Charlie Memo', 'alpha-report-2024': 'Alpha Report', 'zz-q9': 'Gamma Brief', 'yy-r8': 'Annual Review of Frontier Compute Trends',
  } as unknown as TurnPipelineInput['docTitles'];

  it('matches by markdown link, exact id, slug, exact title and title prefix, and traces every document', async () => {
    const s = 'The Beta Study On Compute Markets agrees. So does doc-c. The alpha report concurs. Gamma Brief too. The annual review frontier compute series adds more.';
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: FIVE, docTitles: FIVE_TITLES }), genWith([withStatement(s)]));
    const wp = evidenceWp(result);
    const util = wp.evidence_utilization as { total_docs: number; cited_docs: Array<{ doc_id: string; match_type: string; title?: string }>; utilization_rate: number };
    expect(util.total_docs).toBe(5);
    expect(Object.fromEntries(util.cited_docs.map((c) => [c.doc_id, c.match_type]))).toEqual({
      'beta-study': 'markdown_link', 'doc-c': 'exact_id', 'alpha-report-2024': 'slug', 'zz-q9': 'title_exact', 'yy-r8': 'title_partial',
    });
    expect(util.cited_docs.find((c) => c.doc_id === 'beta-study')?.title).toBe('Beta Study On Compute Markets');
    expect(util.utilization_rate).toBe(100);
    expect(logs()).toContain('[pipeline] Evidence utilization: 5/5 source docs cited (100%)');
    const trace = wp.citation_pipeline as Array<Record<string, unknown>>;
    expect(trace.find((t) => t.doc_id === 'beta-study')).toEqual({
      doc_id: 'beta-study', resolved_title: 'Beta Study On Compute Markets', resolved_url: 'https://example.org/beta', url_type: 'direct',
      provenance_label: 'peer-reviewed', cited: true, match_type: 'markdown_link', linkified: true,
    });
    expect(trace.find((t) => t.doc_id === 'doc-c')).toEqual({
      doc_id: 'doc-c', resolved_title: 'Charlie Memo', resolved_url: null, url_type: 'none', provenance_label: null, cited: true, match_type: 'exact_id', linkified: true,
    });
  });

  it('an uncited document traces as not cited and not linkified, even when another document was linkified (t/2299)', async () => {
    const s = 'The Beta Study On Compute Markets agrees, and nothing else is named here.';
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: FIVE, docTitles: FIVE_TITLES }), genWith([withStatement(s)]));
    const trace = evidenceWp(result).citation_pipeline as Array<Record<string, unknown>>;
    expect(trace.find((t) => t.doc_id === 'doc-c')).toMatchObject({ cited: false, match_type: null, linkified: false });
    expect((evidenceWp(result).evidence_utilization as { utilization_rate: number }).utilization_rate).toBe(20);
    expect(logs()).toContain('[pipeline] Evidence utilization: 1/5 source docs cited (20%)');
  });

  it('rounds the rate, and logs the no-citation line when nothing is cited; with no linkification nothing reads linkified', async () => {
    const two = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: { 'alpha-report-2024': 'Alpha Report', 'doc-c': 'Gamma Brief' } as never }), genWith([withStatement('Alpha Report and Gamma Brief agree on the trend.')]));
    expect((evidenceWp(two).evidence_utilization as { utilization_rate: number }).utilization_rate).toBe(67);
    expect(logs()).toContain('[pipeline] Evidence utilization: 2/3 source docs cited (67%)');
    (console.log as unknown as { mockClear: () => void }).mockClear();
    const none = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX }), genWith([withStatement('Nothing from the brief is named in this statement.')]));
    const trace = evidenceWp(none).citation_pipeline as Array<Record<string, unknown>>;
    expect(trace.map((t) => t.linkified)).toEqual([false, false, false]);
    expect(trace[0]).toMatchObject({ doc_id: 'alpha-report-2024', resolved_title: 'alpha-report-2024', resolved_url: null });
    expect(evidenceWp(none).evidence_utilization).toEqual({ total_docs: 3, cited_docs: [], utilization_rate: 0 });
    expect(logs()).toContain('[pipeline] Evidence utilization: 0/3 — debater did not cite any source documents from evidence brief');
  });

  it('the title-prefix match counts only words over 3 characters, and needs at least 3 of them', async () => {
    const idx: SourceEvidenceIndex = { [NODE]: { facts: [fact('qq-1', 'Open-weight releases cut inference prices by eighty percent')], keyPoints: [] } };
    const titles = { 'qq-1': 'The Big AI Compute Report' } as unknown as TurnPipelineInput['docTitles'];
    // Words over 3 characters: compute, report (2), so no prefix match; counting 3-letter words would give 'the big compute report'.
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: idx, docTitles: titles }), genWith([withStatement('As the big compute report says, costs fall.')]));
    expect((evidenceWp(result).evidence_utilization as { cited_docs: unknown[] }).cited_docs).toEqual([]);
  });

  it('evidence whose entries carry no doc ids has a rate of 0, not NaN', async () => {
    const idx: SourceEvidenceIndex = { [NODE]: { facts: [fact('', 'Open-weight releases cut inference prices by eighty percent')], keyPoints: [] } };
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: idx }), genWith([withStatement('Prices fell, as the evidence says.')]));
    expect(evidenceWp(result).evidence_utilization).toEqual({ total_docs: 0, cited_docs: [], utilization_rate: 0 });
    expect(logs()).toContain('[pipeline] Evidence utilization: 0/0 — debater did not cite any source documents from evidence brief');
  });

  it('a frozen evidence block has no evidence diagnostic, so nothing is verified', async () => {
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, frozenEvidenceBlock: '\n\nFROZEN' }), genWith([withStatement('Alpha Report agrees.')]));
    expect(diags(result, 'evidence')).toEqual([]);
    expect(logs().some((l) => l.startsWith('[pipeline] Evidence utilization:'))).toBe(false);
  });
});

describe('runTurnPipeline post-draft: ungrounded claims', () => {
  const REASON = 'Not found in evidence block or source corpus — from model general knowledge';
  const IDX: SourceEvidenceIndex = {
    [NODE]: {
      facts: [fact('doc-a', 'Training compute doubled every six months between 2018 and 2023')],
      keyPoints: [kp('doc-k', 'Openness speeds diffusion of safety tooling', ['the quoted passage', 'rings true across labs'])],
    },
  };

  it('flags specific assertions with no four-word match in the evidence, truncating long ones, and stores them on the evidence entry', async () => {
    const longClaim = `The Stanford Institute documented ${words(30, 'growth')} in total.`;
    const s = [
      'The Stanford Institute documented a surge in private compute spending.',
      'Recent Market Analysis found that training compute doubled every six months overall.',
      'Independent Auditors found that openness speeds diffusion of safety tooling.',
      'Several Reviewers found the quoted passage rings true in practice.',
      'Big Labs found it.',
      'Experts say the 2021 survey of labs showed rising costs everywhere.',
      "Amazon's scrapped hiring tool shows the risk of opaque automated systems.",
      longClaim,
    ].join(' ');
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: IDX }), genWith([withStatement(s)]));
    const truncated = `${longClaim.slice(0, 147)}...`;
    const expected = [
      { claim: 'The Stanford Institute documented a surge in private compute spending.', reason: REASON },
      { claim: 'Experts say the 2021 survey of labs showed rising costs everywhere.', reason: REASON },
      { claim: "Amazon's scrapped hiring tool shows the risk of opaque automated systems.", reason: REASON },
      { claim: truncated, reason: REASON },
    ];
    expect(evidenceWp(result).ungrounded_claims).toEqual(expected);
    expect(logs()).toContain(`[pipeline] Ungrounded claims: 4 factual assertions not traceable to source corpus — ${expected.map((c) => c.claim.slice(0, 120)).join('; ')}`);
  });

  it('only sentences over 30 characters are checked', async () => {
    const thirty = 'Big Labs Group found it cheap.';
    const longer = 'Big Labs Group found it cheaper.';
    expect([thirty.length, longer.length]).toEqual([30, 32]);
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: IDX }), genWith([withStatement(`${thirty} ${longer}`)]));
    expect(evidenceWp(result).ungrounded_claims).toEqual([{ claim: longer, reason: REASON }]);
  });

  it('a statement with no specific assertions stores and logs nothing; without an evidence entry the claims are only logged', async () => {
    const plain = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: IDX }), genWith([withStatement('Proportionate rules beat blanket bans in most settings we know of.')]));
    expect(evidenceWp(plain)).not.toHaveProperty('ungrounded_claims');
    expect(logs().some((l) => l.startsWith('[pipeline] Ungrounded claims:'))).toBe(false);
    const noEv = await runTurnPipeline(makeBaseInput(), genWith([withStatement('The Stanford Institute documented a surge in private compute spending.')]));
    expect(diags(noEv, 'evidence')).toEqual([]);
    expect(logs()).toContain('[pipeline] Ungrounded claims: 1 factual assertions not traceable to source corpus — The Stanford Institute documented a surge in private compute spending.');
  });
});

describe('runTurnPipeline post-draft: citation validation and resolution diagnostics', () => {
  it('records the validator\'s warnings on both diagnostics and logs them', async () => {
    const s = 'See the "Imaginary Paper on Things" for proof.';
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES }), genWith([withStatement(s)]));
    const bank = buildCitationBank(INDEX, docMetaOf(TITLES), undefined);
    const expected = validateCitationsAgainstBank(s, bank).map((w) => `${w.citation}: ${w.reason}`);
    expect(expected).toEqual(['"Imaginary Paper on Things": Quoted title not found in citation bank — may be fabricated']);
    expect(postDraft(result)).toMatchObject({ citation_warnings: 1, citation_warning_details: expected });
    expect((diags(result, 'draft').at(-1)!.citation_resolution as Record<string, unknown>).warnings).toEqual(expected);
    expect(logs()).toContain(`[pipeline] Citation validation: 1 warning(s): ${expected.join('; ')}`);
  });

  it('puts the resolution diagnostics on the last draft attempt only', async () => {
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES }), genWith([ABSTRACT_DRAFT, SPECIFIC_DRAFT]));
    const ds = diags(result, 'draft');
    expect(ds.length).toBeGreaterThan(1);
    expect(ds.slice(0, -1).every((d) => !('citation_resolution' in d))).toBe(true);
    const bank = buildCitationBank(INDEX, docMetaOf(TITLES), undefined);
    expect(ds.at(-1)!.citation_resolution).toMatchObject({ bank_size: bank.length, matches: extractCitationMatches(result.draft.statement, bank) });
  });

  it('matches the final (linkified) statement against the bank, and lists the supplied documents the draft did not cite', async () => {
    const s = 'The Beta Study On Compute Markets backs proportionate rules.';
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: TITLES }), genWith([withStatement(s)]));
    const ds = diags(result, 'draft');
    const bank = buildCitationBank(INDEX, docMetaOf(TITLES), undefined);
    const finalStatement = linkifyEvidenceCitations(s, TITLES);
    const matches = extractCitationMatches(finalStatement, bank);
    expect(matches.map((m) => m.doc_id)).toEqual(['doc-b']);
    expect(ds.at(-1)!.citation_resolution).toEqual({
      path: 'bank-scrub', bank_size: bank.length, bank_sources: bank.map((e) => e.doc_id),
      citations_extracted: matches.length, citations_matched: matches.length, citations_fabricated: 0,
      resolution_time_ms: expect.any(Number), matches, fabrications: [], warnings: [],
    });
    expect(result.ignoredEvidenceDocIds).toEqual(['alpha-report-2024', 'doc-c']);
    expect(postDraft(result)).toMatchObject({ ignored_evidence_docs: 2, ignored_evidence_titles: ['Alpha Report', 'Gamma Brief'] });
  });

  it('an ignored document with no title entry is listed by its id; an object entry by its title', async () => {
    const titles = { 'doc-b': { title: 'Beta Study On Compute Markets' } } as unknown as TurnPipelineInput['docTitles'];
    const result = await runTurnPipeline(makeBaseInput({ sourceEvidenceIndex: INDEX, docTitles: titles }), genWith([withStatement('Nothing is cited in this one.')]));
    expect(postDraft(result).ignored_evidence_titles).toEqual(['alpha-report-2024', 'Beta Study On Compute Markets', 'doc-c']);
  });

  it('without a bank there are no resolution diagnostics and nothing is ignored', async () => {
    const result = await runTurnPipeline(makeBaseInput(), genWith([withStatement('See the "Imaginary Paper on Things" for proof.')]));
    expect(result.ignoredEvidenceDocIds).toBeUndefined();
    expect(postDraft(result)).toMatchObject({ citation_warnings: 0, citation_warning_details: [], ignored_evidence_docs: 0, ignored_evidence_titles: [] });
  });
});

describe('runTurnPipeline post-draft: the postDraft diagnostics entry', () => {
  it('is one deterministic entry on the turn model with every field', async () => {
    const result = await runTurnPipeline(makeBaseInput({ model: 'turn-model' }), genWith([withStatement('Proportionate rules work.')]));
    expect(diags(result, 'postDraft')).toEqual([{
      stage: 'postDraft', prompt: '', raw_response: '', model: 'turn-model', temperature: 0, response_time_ms: expect.any(Number),
      work_product: {
        auto_split: false, auto_split_paragraphs: 0, citations_scrubbed: 0, scrubbed_citations: [], links_added: 0,
        citation_warnings: 0, citation_warning_details: [], ignored_evidence_docs: 0, ignored_evidence_titles: [],
      },
    }]);
  });
});
