// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Prompt-catalog exclusion allowlist (t/2834).
 *
 * The registry lint (`__tests__/promptCatalog.lint.test.ts`) fails when a discovered
 * prompt-builder (`lib/debate/prompts/*`, `renderer/prompts/*`) or `.prompt` file is neither
 * referenced by `PROMPT_CATALOG` nor listed here. This file is the single, greppable place an
 * intentional exclusion lives — co-located with the catalog + gate (Gate Co-Location).
 *
 * **Every entry needs a `reason`** — an exemption without a reason is how allowlists rot.
 * Seeded from CL's curation ruling (t/2835#1): the 14 INTERNAL debate builders that are
 * opening/version variants, repair micro-prompts, or classifier/gate helpers — conceptually
 * covered by an already-exposed prompt, so they carry the marker instead of a catalog entry.
 */

export interface PromptExclusion {
  /** Exported builder fn name (or `.prompt` basename) that is intentionally NOT catalogued. */
  name: string;
  /** Why it's excluded — required. Keeps the allowlist auditable. */
  reason: string;
}

export const PROMPT_CATALOG_EXCLUDED: PromptExclusion[] = [
  // ── CL INTERNAL (t/2835#1): opening-stage variants — the opening is already represented
  //    top-level by the catalogued `openingStatementPrompt`; these are its per-stage specializations.
  { name: 'planOpeningStagePrompt', reason: 'Opening-stage variant of planStagePrompt; opening is represented by the catalogued openingStatementPrompt (CL t/2835#1).' },
  { name: 'briefOpeningStagePrompt', reason: 'Opening-stage variant of briefStagePrompt; opening is represented by the catalogued openingStatementPrompt (CL t/2835#1).' },
  { name: 'draftOpeningStagePrompt', reason: 'Opening-stage variant of draftStagePrompt; opening is represented by the catalogued openingStatementPrompt (CL t/2835#1).' },
  { name: 'citeOpeningStagePrompt', reason: 'Opening-stage variant of citeStagePrompt; opening is represented by the catalogued openingStatementPrompt (CL t/2835#1).' },
  // ── CL INTERNAL: version / user-seed variants of an already-exposed stage.
  { name: 'briefStagePromptV2', reason: 'A/B version variant of the catalogued briefStagePrompt (CL t/2835#1).' },
  { name: 'draftFromSelectedClaimsPrompt', reason: 'User-seeded-claims variant of the catalogued draftStagePrompt (CL t/2835#1).' },
  // ── CL INTERNAL: repair / classifier / gate helpers — not user-inspected turn prompts.
  { name: 'dolceComplianceRetryPrompt', reason: 'DOLCE-compliance repair micro-prompt (CL t/2835#1).' },
  { name: 'entailmentRepairPrompt', reason: 'Entailment repair micro-prompt (CL t/2835#1).' },
  { name: 'readabilityEditPassPrompt', reason: 'Post-draft readability repair pass: rewrites an already-generated debate turn to the audience reading-grade target while preserving the argument, debate moves, and voice. A mechanical copy-edit transform, not a turn-authoring prompt the reader inspects — INTERNAL, same class as the dolce/entailment repair passes. (CL t/2835#1)' },
  { name: 'classifyCounterfactualTypePrompt', reason: 'Classifier helper, not a user-facing turn prompt (CL t/2835#1).' },
  { name: 'coverageCheckPrompt', reason: 'Coverage gate helper, not a user-facing turn prompt (CL t/2835#1).' },
  { name: 'elementDecompositionPrompt', reason: 'Statement→information-elements helper (CL t/2835#1).' },
  { name: 'cruxRefreshPrompt', reason: 'Mid-debate crux-maintenance micro-prompt (CL t/2835#1).' },
  { name: 'consensusSituationPrompt', reason: 'Niche convergence→enrichment sub-prompt (CL t/2835#1).' },
  { name: 'crossCuttingNodePrompt', reason: 'Niche convergence→enrichment sub-prompt (CL t/2835#1).' },

  // ── Inquiry pipeline (t/3580): backend-only evaluator-model prompt, not user-inspected.
  //    Produces a structured InquiryResult via a single LLM call in the inquiry synthesis pass;
  //    no UX entry point in taxonomy-editor. Will get a catalog entry once the inquiry UX ships.
  { name: 'inquirySynthesisPrompt', reason: 'Backend-only evaluator prompt for the inquiry synthesis pass (t/3580). Not exposed in taxonomy-editor UI.' },
  // ── Past-edit review (t/3563): command-line prompt (line added with Rosetta Stone's OK, p/571#20).
  { name: 'reflectionReviewPrompt', reason: 'Command-line past-edit review prompt (t/3563); run by reflectionReviewCli, not exposed in taxonomy-editor UI.' },
  // ── Claim extraction r5 (t/1268): backend-only extraction prompts, run by the PowerShell pipeline (ClaimExtraction.ps1), not user-inspected.
  { name: 'claim-extract-r5', reason: 'Backend-only claim-extraction system prompt (spec r5 Appendix A, t/1268); run by the PowerShell extraction pipeline, no taxonomy-editor UI entry point yet.' },
  { name: 'claim-repair-r5', reason: 'Backend-only repair prompt for a claim that fails a hard check (spec r5 Appendix A, t/1268); no taxonomy-editor UI entry point yet.' },
  { name: 'claim-concept-r5', reason: 'Backend-only concept-proposal system prompt v1 (spec r5 step 8, t/1273); run by the PowerShell Invoke-ConceptProposalRun, no taxonomy-editor UI entry point.' },
  { name: 'claim-concept-r5.v2', reason: 'Backend-only concept-proposal system prompt v2, the default (spec r5 step 8, t/1273); run by the PowerShell Invoke-ConceptProposalRun, no taxonomy-editor UI entry point.' },
  // ── Claim enrichment passes v2a (t/1453): backend-only, run by the PowerShell pipeline (ClaimEnrichment*.ps1), not user-inspected.
  { name: 'claim-doc-analysis-v2a', reason: 'Backend-only claim-enrichment pass prompt (t/1453); run by the PowerShell pipeline, no taxonomy-editor UI entry point yet.' },
  { name: 'claim-evidence-profile-v2a', reason: 'Backend-only claim-enrichment pass prompt (t/1453); run by the PowerShell pipeline, no taxonomy-editor UI entry point yet.' },
  { name: 'claim-relations-v2a', reason: 'Backend-only claim-enrichment pass prompt (t/1453); run by the PowerShell pipeline, no taxonomy-editor UI entry point yet.' },
  { name: 'claim-stance-v2a', reason: 'Backend-only claim-enrichment pass prompt (t/1453); run by the PowerShell pipeline, no taxonomy-editor UI entry point yet.' },

  // ── CL INTERNAL (t/2859): trivial UI utility, not a user-inspected content prompt.
  //    vernacularPrompt + aphorismPrompt ruled EXPOSE (now catalogued); this is the one
  //    permanent INTERNAL exclusion replacing the provisional t/2859 block.

  // t/4828-C: backend-only PowerShell batch-classification prompt, not user-inspected.
  { name: 'issue-type-classification', reason: 'Backend-only batch issue-type classifier called by Invoke-IssueTypeClassification (t/4833/t/4828). Not exposed in taxonomy-editor UI.' },
  // t/1524, t/1527: post-synthesis glossary pass, a background pass.
  { name: 'glossaryPrompt', reason: 'Post-synthesis glossary pass (t/1524, t/1527): a background pass, not a user-editable prompt; catalog it if the prompt inspector should show it (CL decides).' },
  { name: 'documentTitlePrompt', reason: 'Debate title and description drafted once at creation of a document or URL debate (t/1855, t/1856): a background pass, not a user-editable prompt; catalog it if the prompt inspector should show it.' },
  { name: 'topicTitlePrompt', reason: 'Title of a typed-topic debate whose topic is over 60 chars, drafted once at creation (t/2189, PI D-159): a background pass, not a user-editable prompt.' },
  { name: 'titleRewritePrompt', reason: 'Shorter rewrite of a drafted debate title that came out over 60 chars, one extra call at creation (t/2218): a background pass, not a user-editable prompt.' },
  { name: 'roundTitlesPrompt', reason: 'One title per speaker cycle (Round N) of a finished debate, one cheap call per debate (t/2252, PI D-176a): a background pass, not a user-editable prompt.' },
  // t/1587: HarvestDialog's three AI prompts, moved verbatim from the component into prompts/harvest.ts so the registry lint now discovers them.
  { name: 'buildConflictDescriptionPrompt', reason: 'Harvest dialog conflict-description draft (moved verbatim from HarvestDialog.tsx by t/1587): a per-item background draft, not a user-editable prompt; catalog it if the prompt inspector should show it (CL decides).' },
  { name: 'buildSteelmanCondensationPrompt', reason: 'Harvest dialog steelman condensation (moved verbatim from HarvestDialog.tsx by t/1587): a per-item background draft, not a user-editable prompt; catalog it if the prompt inspector should show it (CL decides).' },
  { name: 'buildConceptProposalPrompt', reason: 'Harvest dialog concept proposal (moved verbatim from HarvestDialog.tsx by t/1587): a per-item background draft, not a user-editable prompt; catalog it if the prompt inspector should show it (CL decides).' },
  { name: 'glossaryTermDraftPrompt', reason: 'Admin Define-this-term draft, scoped to one term (t/1524, t/1527): a background draft, not a user-editable prompt; CL decides if the prompt inspector should show it.' },
  // Test my draft (t/3805): engine-only until a screen can run a part; catalog entry due with t/3793.
  { name: 'draftTurnPrompt', reason: 'Test my draft turn prompt (t/3805); no taxonomy-editor entry point runs it yet. Replace with a catalog entry when the run actions ship.' },
  { name: 'draftFirstLookPrompt', reason: 'Test my draft first look (t/3791); no screen runs it yet. Replace with a catalog entry when the run actions ship.' },
  { name: 'draftSummaryPrompt', reason: 'Test my draft part summary (t/3793); no screen runs it yet. Replace with a catalog entry when the run actions ship.' },
  { name: 'draftCheckPrompt', reason: 'Test my draft second reader (t/3793); no screen runs it yet. Replace with a catalog entry when the run actions ship.' },
  { name: 'draftWhyPrompt', reason: 'Test my draft reader reasons (t/3962); run by draftRunSlice with no prompt of its own to set. Catalog entry due with the other Test my draft prompts.' },
  { name: 'draftJoinPrompt', reason: 'Test my draft join / cannot-work calls (t/4009); run by draftRunSlice with no prompt of its own to set. Catalog entry due with the other Test my draft prompts.' },
  { name: 'draftMarkPrompt', reason: 'Test my draft join / cannot-work calls (t/4009); run by draftRunSlice with no prompt of its own to set. Catalog entry due with the other Test my draft prompts.' },
  { name: 'draftWordingPrompt', reason: 'Test my draft suggested wording (t/4030); run by draftRunSlice with no prompt of its own to set. Catalog entry due with the other Test my draft prompts.' },
];
