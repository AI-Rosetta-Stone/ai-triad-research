// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277: runTurnPipeline's post-draft steps, moved here unchanged from runTurn.ts, one function per step: the readability edit, the
// assumptions extraction, and the deterministic postDraft stage (paragraph split, citation scrub, linkification, evidence utilization,
// ungrounded claims, citation validation and resolution). What they read is the StageRun, the draft and PostDraftInputs; what they
// write is the draft (mutated in place), `run.stageDiags`, `ignoredEvidenceDocIds` and the progress step (p/396#64).

import type { StageDiagnostics, DraftWorkProduct, TurnPipelineResult } from '../types.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { assumptionsExtractionPrompt } from '../prompts.js';
import { scrubCitations, validateCitationsAgainstBank, extractCitationMatches } from '../citationResolution.js';
import type { CitationBankEntry, CitationResolutionDiagnostics, ScrubResult } from '../citationResolution.js';
import type { DocTitleMap, DocMetaMap } from '../evidenceFromSummaries.js';
import { classifyUrl } from '../urlClassify.js';
import { parseStageResponse, toPromptJson } from './runTurn-stages.js';
import { splitIntoParagraphs } from './repair.js';
import { warnUnparagraphed } from './assemble.js';
import { runReadabilityEditPass } from './readabilityEditPass.js';
import { keepLeadInThroughEdit } from './leadInEdit.js';
import type { StageRun } from './stage-context.js';

/** A single-paragraph statement longer than this many words is split by the deterministic safety net (the prompt's threshold, t/1888). */
export const AUTO_SPLIT_MIN_WORDS = 120;

/** Key-point text as a string: strings pass through, string arrays are joined, anything else is empty. */
export function keyPointText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string').join(' ');
  return undefined;
}

/** What the post-draft steps read besides the StageRun and the draft: the evidence and the citation bank. */
export interface PostDraftInputs {
  evidenceBlock: string;
  evidenceDocIds: Set<string>;
  citationBank: CitationBankEntry[];
  citationBankBuildTime: number;
  citationPathUsed: 'tool-calling' | 'bank-scrub';
  /** Written: the supplied evidence docs the draft did not cite. */
  ignoredEvidenceDocIds: string[];
}

type CitedDoc = { doc_id: string; title?: string; match_type: string };

/** The postDraft progress step and the readability edit pass. Returns the edit's metadata when the draft has a statement. */
async function readabilityEdit(run: StageRun, draft: DraftWorkProduct | undefined): Promise<TurnPipelineResult['editing_meta']> {
  const { input, generate, onProgress, totalStages } = run;
  let editingMeta: TurnPipelineResult['editing_meta'];
  // ── Post-draft readability edit pass ──
  onProgress?.('postDraft', `${input.label} post-processing draft...`, { step: run.nextStep(), total: totalStages });
  if (draft?.statement) {
    const editResult = await runReadabilityEditPass(draft.statement, input.audience, generate, input.model, `${input.label}`, keepLeadInThroughEdit(input), input.docTitles);
    (draft as Record<string, unknown>).statement = editResult.statement;
    editingMeta = editResult.editing_meta;
  }
  return editingMeta;
}

async function applyExtractedAssumptions(run: StageRun, draft: DraftWorkProduct): Promise<void> {
  const { input, generate } = run;
  const assumptionsPrompt = assumptionsExtractionPrompt(draft.statement);
  const assumptionsRaw = await generate(assumptionsPrompt, input.model, { temperature: 0 }, `${input.label} assumptions`);
  const assumptionsParsed = parseStageResponse<{ key_assumptions?: { assumption: string; if_wrong: string }[] }>(assumptionsRaw, 'postDraft');
  if (assumptionsParsed.product?.key_assumptions?.length) {
    (draft as Record<string, unknown>).key_assumptions = assumptionsParsed.product.key_assumptions;
  }
}

async function extractAssumptions(run: StageRun, draft: DraftWorkProduct | undefined): Promise<void> {
  const { input } = run;
  // ── Post-Draft assumptions extraction (lightweight LLM call) ──
  // Deferred from Draft to reduce cognitive load during generation (t/298).
  // Opening turns already produce key_assumptions — only extract for non-opening turns.
  if (draft?.statement && !draft.key_assumptions?.length) {
    try {
      await applyExtractedAssumptions(run, draft);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Post-draft assumptions extraction failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    }
  }
}

function autoSplitDraft(input: StageRun['input'], draft: DraftWorkProduct | undefined): { autoSplitApplied: boolean; autoSplitParagraphs: number } {
  // ── Post-draft paragraph auto-split ──
  // Single-paragraph statements are a formatting issue, not a content issue.
  // Deterministic splitting saves a full 30K-token LLM retry.
  let autoSplitApplied = false;
  let autoSplitParagraphs = 0;
  // t/1888: the WARN looks at what the model wrote, BEFORE this safety net splits it, so it counts how often the instruction is ignored.
  // The threshold is the prompt's: a statement of about 120 words or fewer stays one paragraph (spec docs/ux/debate-statement-readability.md).
  if (draft?.statement && !draft.statement.includes('\n\n') && draft.statement.trim().split(/\s+/).length > AUTO_SPLIT_MIN_WORDS) {
    warnUnparagraphed(draft.statement, input.label); // only a statement with no blank line can warn, so it sits inside this branch
    const splitResult = splitIntoParagraphs(draft.statement);
    if (splitResult !== draft.statement) {
      autoSplitParagraphs = splitResult.split(/\n\s*\n/).length;
      draft.statement = splitResult;
      autoSplitApplied = true;
      getGlobalRecorder()?.record({
        type: 'turn.repair', component: 'turn-pipeline', level: 'info',
        speaker: input.label,
        message: `Auto-split single paragraph into ${autoSplitParagraphs} paragraphs`,
        data: { original_length: draft.statement.length, paragraph_count: autoSplitParagraphs },
      });
      console.log(`[pipeline] Auto-split single paragraph into ${autoSplitParagraphs} paragraphs`);
    }
  }
  return { autoSplitApplied, autoSplitParagraphs };
}

function scrubDraftCitations(citationBank: CitationBankEntry[], draft: DraftWorkProduct | undefined): { citationScrubResult: ScrubResult | undefined; citationScrubOriginal: string | undefined } {
  // ── Post-draft citation scrub ──
  // Deterministically remove fabricated citations not in the citation bank.
  let citationScrubResult: import('../citationResolution.js').ScrubResult | undefined;
  let citationScrubOriginal: string | undefined;
  if (citationBank.length > 0 && draft?.statement) {
    citationScrubOriginal = draft.statement; // preserve pre-scrub text for Diff Viewer
    const scrub = scrubCitations(draft.statement, citationBank);
    if (scrub.removed.length > 0) {
      draft.statement = scrub.cleanedDraft;
      citationScrubResult = scrub;
      console.log(`[pipeline] Citation scrub: removed ${scrub.removed.length} fabricated citation(s): ${scrub.removed.join(', ')}`);
    }
  }
  return { citationScrubResult, citationScrubOriginal };
}

async function linkifyDraft(input: StageRun['input'], draft: DraftWorkProduct | undefined): Promise<boolean> {
  // ── Post-draft linkification: replace title mentions with clickable links ──
  let linkificationApplied = false;
  let preLinkStatement = '';
  if (draft?.statement && input.docTitles) {
    preLinkStatement = draft.statement;
    const { linkifyEvidenceCitations } = await import('../evidenceFromSummaries.js');
    draft.statement = linkifyEvidenceCitations(draft.statement, input.docTitles);
    linkificationApplied = draft.statement !== preLinkStatement;
  }
  return linkificationApplied;
}

/** The title-word match, tried last: the first four long title words, in order. */
function matchTitlePartial(citedDocs: CitedDoc[], docId: string, title: string | undefined, titleLower: string, statementLower: string): void {
  const titleWords = titleLower.split(/\s+/).filter((w: string) => w.length > 3);
  if (titleWords.length >= 3) {
    const trigram = titleWords.slice(0, 4).join(' ');
    if (statementLower.includes(trigram)) {
      citedDocs.push({ doc_id: docId, title, match_type: 'title_partial' });
    }
  }
}

/** The names an evidence doc can be cited by: its slug, its title (and lowercased), and its resolved URL. */
function docRefOf(docId: string, docMeta: DocTitleMap | DocMetaMap | undefined): { slug: string; title: string | undefined; titleLower: string | undefined; resolvedUrl: string | null | undefined } {
  const slug = docId.replace(/-\d{4}(-\d+)?$/, '').replace(/-/g, ' ');
  const entry = docMeta?.[docId];
  const title = typeof entry === 'string' ? entry : entry?.title;
  const titleLower = title?.toLowerCase();
  const resolvedUrl = typeof entry === 'object' ? entry?.resolved_url : undefined;
  return { slug, title, titleLower, resolvedUrl };
}

/** One evidence doc: how (if at all) the statement cites it, appended to `citedDocs`. */
function matchCitedDoc(citedDocs: CitedDoc[], docId: string, draft: DraftWorkProduct, statementLower: string, docMeta: DocTitleMap | DocMetaMap | undefined): void {
  const { slug, title, titleLower, resolvedUrl } = docRefOf(docId, docMeta);
  // Check for markdown link pattern: [Title](url)
  if (resolvedUrl && draft.statement.includes(`](${resolvedUrl})`)) {
    citedDocs.push({ doc_id: docId, title, match_type: 'markdown_link' });
  } else if (statementLower.includes(docId)) {
    citedDocs.push({ doc_id: docId, title, match_type: 'exact_id' });
  } else if (statementLower.includes(slug)) {
    citedDocs.push({ doc_id: docId, title, match_type: 'slug' });
  } else if (titleLower && statementLower.includes(titleLower)) {
    citedDocs.push({ doc_id: docId, title, match_type: 'title_exact' });
  } else if (titleLower) {
    matchTitlePartial(citedDocs, docId, title, titleLower, statementLower);
  }
}

/** The distinct doc ids among the evidence work product's facts and key points. */
function evidenceDocIdsOf(wp: Record<string, unknown>): string[] {
  const facts = (wp?.facts as Array<{ doc_id?: string }>) ?? [];
  const keyPoints = (wp?.keyPoints as Array<{ doc_id?: string }>) ?? [];
  const allDocIds = [...new Set([...facts.map(f => f.doc_id), ...keyPoints.map(kp => kp.doc_id)].filter(Boolean))] as string[];
  return allDocIds;
}

/** A citation-pipeline trace entry's doc fields: title, URL and its type, provenance label. */
function docMetaTraceFields(docId: string, meta: { title?: string } | undefined) {
  return {
    resolved_title: meta?.title ?? docId,
    resolved_url: (meta as { resolved_url?: string })?.resolved_url ?? null,
    url_type: classifyUrl((meta as { resolved_url?: string })?.resolved_url ?? ''),
    provenance_label: (meta as { provenance_label?: string })?.provenance_label ?? null,
  };
}

/** A citation-pipeline trace entry's citation fields: cited, how, and whether linkified. */
function citedTraceFields(cited: CitedDoc | undefined, linkificationApplied: boolean) {
  return {
    cited: !!cited,
    match_type: cited?.match_type ?? null,
    linkified: linkificationApplied && cited !== undefined, // t/2299: an uncited doc is never linkified (was cited?.match_type !== null, true for undefined)
  };
}

function recordEvidenceUtilization(input: StageRun['input'], evidenceBlock: string, draft: DraftWorkProduct | undefined, stageDiags: StageDiagnostics[], linkificationApplied: boolean): void {
  // ── Evidence citation verification ──
  // Check if the debater actually cited any source documents from the evidence brief.
  if (evidenceBlock && draft?.statement) {
    const evidenceDiag = stageDiags.find(d => d.stage === 'evidence');
    if (evidenceDiag) {
      const wp = evidenceDiag.work_product as Record<string, unknown>;
      const allDocIds = evidenceDocIdsOf(wp);
      const statementLower = draft.statement.toLowerCase();
      const docMeta = input.docTitles as import('../evidenceFromSummaries.js').DocTitleMap | import('../evidenceFromSummaries.js').DocMetaMap | undefined;
      const citedDocs: Array<{ doc_id: string; title?: string; match_type: string }> = [];
      for (const docId of allDocIds) {
        matchCitedDoc(citedDocs, docId, draft, statementLower, docMeta);
      }
      const utilizationRate = allDocIds.length > 0 ? citedDocs.length / allDocIds.length : 0;
      (wp as Record<string, unknown>).evidence_utilization = {
        total_docs: allDocIds.length,
        cited_docs: citedDocs,
        utilization_rate: Math.round(utilizationRate * 100),
      };
      // Build per-doc citation pipeline trace
      const docMetaForPipeline = input.docTitles;
      const pipelineTrace = allDocIds.map(docId => {
        const metaEntry = docMetaForPipeline?.[docId];
        const meta = typeof metaEntry === 'string' ? { title: metaEntry } : metaEntry;
        const cited = citedDocs.find(cd => cd.doc_id === docId);
        return {
          doc_id: docId,
          ...docMetaTraceFields(docId, meta),
          ...citedTraceFields(cited, linkificationApplied),
        };
      });
      (wp as Record<string, unknown>).citation_pipeline = pipelineTrace;

      if (citedDocs.length > 0) {
        console.log(`[pipeline] Evidence utilization: ${citedDocs.length}/${allDocIds.length} source docs cited (${Math.round(utilizationRate * 100)}%)`);
      } else {
        console.log(`[pipeline] Evidence utilization: 0/${allDocIds.length} — debater did not cite any source documents from evidence brief`);
      }
    }
  }
}

function addKeyPointFragments(groundedFragments: Set<string>, evidenceKPs: Array<{ point?: string; verbatim?: string }>): void {
  for (const kp of evidenceKPs) {
    // verbatim is a string or, in some evidence-index entries, a string array (t/296 live index).
    for (const text of [keyPointText(kp.point), keyPointText(kp.verbatim)]) {
      if (!text) continue;
      const words = text.toLowerCase().split(/\s+/);
      for (let w = 0; w <= words.length - 4; w++) {
        groundedFragments.add(words.slice(w, w + 4).join(' '));
      }
    }
  }
}

function groundedFragmentsOf(evidenceWpForGrounding: Record<string, unknown> | undefined): Set<string> {
  const groundedFragments = new Set<string>();
  const evidenceFacts = (evidenceWpForGrounding?.facts as Array<{ claim?: string }>) ?? [];
  const evidenceKPs = (evidenceWpForGrounding?.keyPoints as Array<{ point?: string; verbatim?: string }>) ?? [];
  for (const f of evidenceFacts) {
    if (f.claim) {
      // Extract key phrases (3+ word sequences with a named entity or number)
      const words = f.claim.toLowerCase().split(/\s+/);
      for (let w = 0; w <= words.length - 4; w++) {
        groundedFragments.add(words.slice(w, w + 4).join(' '));
      }
    }
  }
  addKeyPointFragments(groundedFragments, evidenceKPs);
  return groundedFragments;
}

function ungroundedClaimsIn(sentences: string[], specificPattern: RegExp, groundedFragments: Set<string>): Array<{ claim: string; reason: string }> {
  const ungroundedClaims: Array<{ claim: string; reason: string }> = [];
  for (const sentence of sentences) {
    if (!specificPattern.test(sentence)) continue;

    // Check if any 4-word sequence from this sentence matches the evidence
    const sentWords = sentence.toLowerCase().split(/\s+/);
    let isGrounded = false;
    for (let w = 0; w <= sentWords.length - 4; w++) {
      if (groundedFragments.has(sentWords.slice(w, w + 4).join(' '))) {
        isGrounded = true;
        break;
      }
    }

    if (!isGrounded) {
      ungroundedClaims.push({
        claim: sentence.length > 150 ? sentence.slice(0, 147) + '...' : sentence,
        reason: 'Not found in evidence block or source corpus — from model general knowledge',
      });
    }
  }
  return ungroundedClaims;
}

function detectUngroundedClaims(draft: DraftWorkProduct | undefined, stageDiags: StageDiagnostics[]): void {
  // ── Ungrounded claims detection ──
  // Find specific factual claims in the statement that don't match any source in the
  // evidence block or evidence index. These are from the LLM's parametric knowledge.
  if (draft?.statement) {
    const evidenceDiagForGrounding = stageDiags.find(d => d.stage === 'evidence');
    const evidenceWpForGrounding = evidenceDiagForGrounding?.work_product as Record<string, unknown> | undefined;

    // Build a set of "grounded" text fragments from the evidence
    const groundedFragments = groundedFragmentsOf(evidenceWpForGrounding);

    // Extract specific factual assertions from the statement
    // (sentences with named entities, numbers, dates, or specific references)
    const sentences = draft.statement
      .replace(/\n+/g, ' ')
      .split(/(?<=[.!?])\s+/)
      .filter(s => s.length > 30);

    const specificPattern = /(?:[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+.*(?:study|report|found|showed|documented|revealed))|(?:(?:a|the)\s+\d{4}\s+(?:study|report|survey|analysis))|(?:[A-Z][a-z]+'s?\s+(?:scrapped|hiring|recruiting|algorithm))/;

    const ungroundedClaims = ungroundedClaimsIn(sentences, specificPattern, groundedFragments);

    if (ungroundedClaims.length > 0) {
      // Store on the evidence work product for diagnostics
      const evidenceWpToUpdate = evidenceDiagForGrounding?.work_product as Record<string, unknown> | undefined;
      if (evidenceWpToUpdate) {
        evidenceWpToUpdate.ungrounded_claims = ungroundedClaims;
      }
      const claimSnippets = ungroundedClaims.map(c => c.claim.slice(0, 120)).join('; ');
      console.log(`[pipeline] Ungrounded claims: ${ungroundedClaims.length} factual assertions not traceable to source corpus — ${claimSnippets}`);
    }
  }
}

function validateDraftCitations(citationBank: CitationBankEntry[], draft: DraftWorkProduct | undefined): string[] {
  // ── Post-draft citation validation (both paths) ──
  // Validate all citation-like strings against the bank.
  // Warnings are recorded in diagnostics for the UI/judge.
  let citationWarnings: string[] = [];
  if (citationBank.length > 0 && draft?.statement) {
    const warnings = validateCitationsAgainstBank(draft.statement, citationBank);
    if (warnings.length > 0) {
      citationWarnings = warnings.map(w => `${w.citation}: ${w.reason}`);
      console.log(`[pipeline] Citation validation: ${warnings.length} warning(s): ${citationWarnings.join('; ')}`);
    }
  }
  return citationWarnings;
}

function addScrubDiff(diagnostics: CitationResolutionDiagnostics, citationScrubOriginal: string, citationScrubResult: ScrubResult): void {
  const origLines = citationScrubOriginal.split('\n');
  const cleanedLines = citationScrubResult.cleanedDraft.split('\n');
  let linesRemoved = 0;
  let linesModified = 0;
  const maxLen = Math.max(origLines.length, cleanedLines.length);
  for (let li = 0; li < maxLen; li++) {
    if (li >= cleanedLines.length) { linesRemoved++; continue; }
    if (li >= origLines.length) continue;
    if (origLines[li] !== cleanedLines[li]) linesModified++;
  }
  diagnostics.scrub_diff = {
    lines_removed: linesRemoved,
    lines_modified: linesModified,
    original_length: citationScrubOriginal.length,
    cleaned_length: citationScrubResult.cleanedDraft.length,
  };
  diagnostics.scrub_original = citationScrubOriginal;
}

function addIgnoredEvidence(citationMatches: ReturnType<typeof extractCitationMatches>, evidenceDocIds: Set<string>, ignoredEvidenceDocIds: string[]): void {
  const citedDocIds = new Set(citationMatches.map(m => m.doc_id));
  for (const docId of evidenceDocIds) {
    if (!citedDocIds.has(docId)) ignoredEvidenceDocIds.push(docId);
  }
}

function recordCitationResolution(stageDiags: StageDiagnostics[], draft: DraftWorkProduct | undefined, p: PostDraftInputs, scrub: { citationScrubResult: ScrubResult | undefined; citationScrubOriginal: string | undefined }, citationWarnings: string[]): void {
  const { evidenceDocIds, citationBank, citationBankBuildTime, citationPathUsed, ignoredEvidenceDocIds } = p;
  const { citationScrubResult, citationScrubOriginal } = scrub;
  // Record rich citation resolution diagnostics on the draft stage diagnostic
  if (citationBank.length > 0) {
    const draftDiag = [...stageDiags].reverse().find(d => d.stage === 'draft');
    if (draftDiag) {
      const citationResolutionT0 = Date.now();
      const citationMatches = draft?.statement
        ? extractCitationMatches(draft.statement, citationBank)
        : [];
      const citationFabrications = citationScrubResult?.fabrications ?? [];
      const citationResolutionTime = citationBankBuildTime + (Date.now() - citationResolutionT0);

      const diagnostics: CitationResolutionDiagnostics = {
        path: citationPathUsed,
        bank_size: citationBank.length,
        bank_sources: citationBank.map(e => e.doc_id),
        citations_extracted: citationMatches.length + citationFabrications.length,
        citations_matched: citationMatches.length,
        citations_fabricated: citationFabrications.length,
        resolution_time_ms: citationResolutionTime,
        matches: citationMatches,
        fabrications: citationFabrications,
        warnings: citationWarnings,
      };

      // Path A scrub diff
      if (citationScrubOriginal && citationScrubResult) {
        addScrubDiff(diagnostics, citationScrubOriginal, citationScrubResult);
      }

      (draftDiag as Record<string, unknown>).citation_resolution = diagnostics;

      // Compute ignored evidence: docs we supplied but the draft didn't cite
      addIgnoredEvidence(citationMatches, evidenceDocIds, ignoredEvidenceDocIds);
    }
  }
}

/** The post-draft steps, in order. Mutates the draft; returns the draft JSON (taken after the scrub, before linkification) and the edit metadata. */
export async function postDraftStage(run: StageRun, draft: DraftWorkProduct | undefined, p: PostDraftInputs): Promise<{ draftJson: string; editingMeta: TurnPipelineResult['editing_meta'] }> {
  const { input, stageDiags } = run;
  const { evidenceBlock, citationBank, ignoredEvidenceDocIds } = p;
  const editingMeta = await readabilityEdit(run, draft);

  await extractAssumptions(run, draft);

  // ── Post-Draft deterministic processing (postDraft stage) ──
  // 6 steps: paragraph split, citation scrub, linkification, evidence utilization, ungrounded claims, citation validation.
  // Instrumented separately from Draft LLM generation for observability.
  const postDraftT0 = Date.now();

  const { autoSplitApplied, autoSplitParagraphs } = autoSplitDraft(input, draft);
  const { citationScrubResult, citationScrubOriginal } = scrubDraftCitations(citationBank, draft);
  const draftJson = toPromptJson(draft);
  const linkificationApplied = await linkifyDraft(input, draft);
  recordEvidenceUtilization(input, evidenceBlock, draft, stageDiags, linkificationApplied);
  detectUngroundedClaims(draft, stageDiags);
  const citationWarnings = validateDraftCitations(citationBank, draft);
  recordCitationResolution(stageDiags, draft, p, { citationScrubResult, citationScrubOriginal }, citationWarnings);

  // ── Record postDraft diagnostics ──
  const postDraftElapsed = Date.now() - postDraftT0;
  stageDiags.push({
    stage: 'postDraft',
    prompt: '',
    raw_response: '',
    model: input.model,
    temperature: 0,
    response_time_ms: postDraftElapsed,
    work_product: {
      auto_split: autoSplitApplied,
      auto_split_paragraphs: autoSplitApplied ? autoSplitParagraphs : 0,
      citations_scrubbed: citationScrubResult?.removed?.length ?? 0,
      scrubbed_citations: citationScrubResult?.removed ?? [],
      links_added: linkificationApplied ? 1 : 0,
      citation_warnings: citationWarnings.length,
      citation_warning_details: citationWarnings,
      ignored_evidence_docs: ignoredEvidenceDocIds.length,
      ignored_evidence_titles: ignoredEvidenceDocIds.map(id => {
        const entry = (input.docTitles as import('../evidenceFromSummaries.js').DocTitleMap | import('../evidenceFromSummaries.js').DocMetaMap | undefined)?.[id];
        return typeof entry === 'string' ? entry : entry?.title ?? id;
      }),
    },
  });
  return { draftJson, editingMeta };
}
