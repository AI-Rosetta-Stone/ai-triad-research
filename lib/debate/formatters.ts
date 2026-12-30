// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Output formatters for the CLI debate runner.
 * Slug generation, Markdown export, diagnostics/harvest output builders.
 */

import { seatInfoFor } from './seatInfo.js';
import type { DebateSession, SpeakerId, TranscriptEntry } from './types.js';
import { debateRoleLabel } from './debateRoleLabel.js';
import { normalizeVerdict } from './types.js';
import { orderSynthesisLists } from './synthesisOrder.js';
import { stripRestorePoint } from './restorePoint.js';
import { assertExportTopic } from './sessionTopic.js';
import { synthesisBrief, hasStructuredSynthesis } from './synthesisBrief.js';
import { synthesisWriterLine } from './synthesisWriterLine.js';
import { factCheckExportView, factCheckSummaryText, searchNote } from './factCheckExport.js';
import { citedSourceLines } from './sourcesCited.js';
import { AI_DEBATERS_LINE } from './debateExport.js';
import type { CampSlice } from './campSlice.js';
import {
  extractConflictCandidates,
  extractSteelmanCandidates,
  extractDebateRefCandidates,
  extractVerdictCandidates,
  extractConceptCandidates,
} from './harvestUtils.js';

// ── Slug generation (port of New-Slug.ps1) ───────────────

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'of', 'in', 'to', 'for', 'with', 'on', 'at',
  'is', 'it', 'by', 'that', 'this', 'be', 'are', 'was', 'or', 'not',
]);

export function generateSlug(text: string, maxLength: number = 60): string {
  // Normalize Unicode → ASCII approximation
  let slug = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  slug = slug.toLowerCase();
  slug = slug.replace(/[^\w\s-]/g, '');  // keep word chars, spaces, hyphens
  slug = slug.replace(/[\s_]+/g, '-');    // collapse whitespace to hyphens
  slug = slug.replace(/^-+|-+$/g, '');    // trim leading/trailing hyphens

  // Remove stop words
  slug = slug.split('-').filter(w => !STOP_WORDS.has(w)).join('-');
  slug = slug.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');

  if (slug.length > maxLength) {
    slug = slug.substring(0, maxLength);
    const lastHyphen = slug.lastIndexOf('-');
    if (lastHyphen > 10) slug = slug.substring(0, lastHyphen);
  }

  if (!slug) {
    slug = `debate-${new Date().toISOString().slice(0, 10)}`;
  }

  return slug;
}

// ── Markdown export ──────────────────────────────────────

function speakerLabel(speaker: string, camps: CampSlice): string {
  if (speaker === 'user') return 'Moderator';
  if (speaker === 'system') return 'Moderator'; // t/2461: a debate-written entry says its role, never 'System' (the entry's own role is debateRoleLabel's)
  const info = seatInfoFor(camps)[speaker]; // t/2820
  return info ? `${info.label} (${info.pov})` : speaker;
}

/** The heading name of an entry: the debate role (Design t/2460#2) for an entry no camp and no person wrote, else the speaker's label. */
function entryHeadingLabel(entry: { speaker: string; type: string }, camps: CampSlice): string {
  return debateRoleLabel(entry)?.speaker ?? speakerLabel(entry.speaker, camps);
}

/** @param camps The debate topic's camps (t/2778, PA t/2778#33): the command line passes the topic it gave the engine. */
export function formatDebateMarkdown(input: DebateSession, camps: CampSlice): string {
  assertExportTopic(input, camps.id, 'formatDebateMarkdown');   // t/2855: before anything is built; the reader's topic is the camps' topic
  const session = stripRestorePoint(input); // t/2471: a restore point carries deleted text and is never exported
  const lines: string[] = [];
  pushHeaderBlock(lines, session, camps);
  pushTopicBlock(lines, session);
  pushOpeningsSection(lines, session, camps);
  pushDebateSection(lines, session, camps);
  pushSynthesisSection(lines, session, camps);
  pushFactChecksSection(lines, session);
  const sources = citedSourceLines(session);
  if (sources.length > 0) lines.push('## Sources cited', '', ...sources, '');
  return lines.join('\n');
}

// ── formatDebateMarkdown section builders (t/2654: one builder per section so
//    each stays at McCabe complexity ≤ 10; the push order is unchanged) ──

function pushHeaderBlock(lines: string[], session: DebateSession, camps: CampSlice): void {
  lines.push(`# Debate: ${session.title}`);
  lines.push('');
  lines.push(AI_DEBATERS_LINE, '');   // t/3784
  lines.push(`**Date:** ${session.created_at.slice(0, 10)} | **Model:** ${session.debate_model ?? 'default'} | **Protocol:** ${session.protocol_id ?? 'structured'}`);
  lines.push(`**Debaters:** ${session.active_povers.filter(p => p !== 'user').map(p => speakerLabel(p, camps)).join(', ')}`);
  lines.push('');
}

function pushTopicBlock(lines: string[], session: DebateSession): void {
  lines.push('## Topic');
  lines.push('');
  lines.push(session.topic.final);
  if (session.topic.refined && session.topic.refined !== session.topic.original) {
    lines.push('');
    lines.push(`*Original:* ${session.topic.original}`);
    lines.push(`*Refined:* ${session.topic.refined}`);
  }
  lines.push('');
}

function pushOpeningsSection(lines: string[], session: DebateSession, camps: CampSlice): void {
  const openings = session.transcript.filter(e => e.type === 'opening' && e.status !== 'stopped'); // t/3774
  if (openings.length === 0) return;
  lines.push('## Opening Statements');
  lines.push('');
  for (const entry of openings) {
    lines.push(`### ${entryHeadingLabel(entry, camps)}`);
    lines.push('');
    lines.push(entry.content);
    lines.push('');
    if (entry.taxonomy_refs.length > 0) {
      lines.push(`*Taxonomy refs:* ${entry.taxonomy_refs.map(r => `\`${r.node_id}\``).join(', ')}`);
      lines.push('');
    }
  }
}

function pushDebateSection(lines: string[], session: DebateSession, camps: CampSlice): void {
  const debates = session.transcript.filter(e =>
    e.type === 'statement' || e.type === 'question' || e.type === 'probing',
  );
  if (debates.length === 0) return;
  lines.push('## Debate');
  lines.push('');
  for (const entry of debates) {
    pushDebateEntryHeading(lines, entry, camps);
    pushDebateEntryContent(lines, entry);
    pushDebateEntryRefs(lines, entry);
  }
}

function pushDebateEntryHeading(lines: string[], entry: TranscriptEntry, camps: CampSlice): void {
  if (entry.type === 'question') {
    lines.push(`### Moderator`);
  } else if (entry.type === 'probing') {
    lines.push('### Probing Questions');
  } else {
    const target = entry.addressing ? ` → ${speakerLabel(entry.addressing as string, camps)}` : '';
    lines.push(`### ${entryHeadingLabel(entry, camps)}${target}`);
  }
}

function pushDebateEntryContent(lines: string[], entry: TranscriptEntry): void {
  const meta = entry.metadata as Record<string, unknown> | undefined;
  const focusPoint = meta?.focus_point as string | undefined;
  if (focusPoint) {
    lines.push(`\\textcolor{NavyBlue}{\\textit{Focus: ${focusPoint.replace(/[\\{}]/g, '\\$&')}}}`);
    lines.push('');
  }
  lines.push('');
  if (entry.type === 'probing') {
    // Ensure each numbered question is separated by a blank line for pandoc
    const questions = entry.content.split(/\n(?=\*?\d+\.\s)/);
    for (const q of questions) {
      lines.push(q.trim().replace(/\\/g, '\\\\').replace(/@/g, '\\@'));
      lines.push('');
    }
  } else {
    // Escape @ mentions so pandoc doesn't treat them as citations
    lines.push(entry.content.replace(/\\/g, '\\\\').replace(/@/g, '\\@'));
    lines.push('');
  }
}

function pushDebateEntryRefs(lines: string[], entry: TranscriptEntry): void {
  if (entry.taxonomy_refs.length > 0) {
    lines.push(`*Refs:* ${entry.taxonomy_refs.map(r => `\`${r.node_id}\``).join(', ')}`);
    lines.push('');
  }
  if (entry.policy_refs && entry.policy_refs.length > 0) {
    lines.push(`*Policy refs:* ${entry.policy_refs.map(r => `\`${typeof r === 'string' ? r : r.policy_id}\``).join(', ')}`);
    lines.push('');
  }
}

function pushSynthesisSection(lines: string[], session: DebateSession, camps: CampSlice): void {
  const synthesis = session.transcript.find(e => e.type === 'concluding');
  if (!synthesis) return;
  lines.push('## Synthesis');
  lines.push('');
  const writer = synthesisWriterLine(synthesis);
  if (writer) lines.push(writer, '');

  // Use the structured synthesis data if available for proper markdown formatting
  const rawSynth = (synthesis.metadata as Record<string, unknown>)?.synthesis as Record<string, unknown> | undefined;
  // t/769: the same relevance order the synthesis card shows.
  const synthData = orderSynthesisLists(rawSynth);
  if (synthData && hasStructuredSynthesis(synthData)) {
    // t/810: the brief follows the synthesis panel's sections and order (spec docs/ux/debate-synthesis-v2.md §3).
    lines.push(...synthesisBrief(synthData, { debaters: session.active_povers, topic: session.topic?.final, argumentNetwork: session.argument_network, transcriptIds: session.transcript?.map(e => e.id), camps }, { level: 3 }));
    lines.push('');
  } else {
    // Fallback to raw content
    lines.push(synthesis.content);
    lines.push('');
  }
}

function pushFactChecksSection(lines: string[], session: DebateSession): void {
  const factChecks = session.transcript.filter(e => e.type === 'fact-check');
  if (factChecks.length === 0) return;
  const counts: Record<string, number> = {};
  for (const fc of factChecks) {
    bump(counts, factCheckExportView(fc).label);
  }
  const summary = Object.entries(counts).map(([v, n]) => `${n} ${v}`).join(', ');

  lines.push('## Fact Checks');
  lines.push('');
  lines.push(`*${factChecks.length} check${factChecks.length === 1 ? '' : 's'}: ${summary}*`);
  lines.push('');
  for (const fc of factChecks) {
    const meta = fc.metadata as Record<string, unknown> | undefined;
    // t/771: verdict from metadata (either shape), printed once; body without a repeated verdict.
    const { label, text } = factCheckSummaryText(fc);
    const source = (meta?.source as string | undefined) === 'auto' ? 'auto' : 'user';
    const confidence = meta?.confidence ? ` (confidence: ${meta.confidence})` : '';
    const unsearched = searchNote(fc);   // t/3414
    const noSearch = unsearched ? ` _(${unsearched.tag})_` : '';
    lines.push(`- **${label}** _[${source}]_${confidence}${noSearch}: ${text}`);
    for (const s of factCheckExportView(fc).sourceLinks) lines.push(`  - ${[s.title, s.url].filter(Boolean).join(' | ')}`);
  }
  lines.push('');
}

// ── Diagnostics output ───────────────────────────────────

export function buildDiagnosticsOutput(session: DebateSession): object {
  return {
    debate_id: session.id,
    entries: session.diagnostics?.entries ?? {},
    overview: session.diagnostics?.overview ?? {
      total_ai_calls: 0,
      total_response_time_ms: 0,
      claims_accepted: 0,
      claims_rejected: 0,
      move_type_counts: {},
      disagreement_type_counts: {},
    },
    verification: computeVerificationDiagnostics(session),
  };
}

/**
 * Aggregate fact-check activity across the transcript and argument network.
 * Covers both auto-verification (inline, Gemini-grounded) and user-invoked checks.
 */
function computeVerificationDiagnostics(session: DebateSession): {
  total_checks: number;
  auto_checks: number;
  user_checks: number;
  verdict_counts: Record<string, number>;
  auto_verdict_counts: Record<string, number>;
  user_verdict_counts: Record<string, number>;
  confidence_counts: Record<string, number>;
  precise_belief_claims: number;
  precise_beliefs_verified: number;
  precise_belief_coverage: number;
  claim_verification_status_counts: Record<string, number>;
} {
  const factChecks = session.transcript.filter(e => e.type === 'fact-check');
  const tally = tallyFactCheckVerdicts(factChecks);
  const coverage = preciseBeliefCoverage(session);
  const claimStatusCounts = tallyClaimStatuses(session.argument_network?.nodes ?? []);

  return {
    total_checks: factChecks.length,
    auto_checks: tally.auto,
    user_checks: tally.user,
    verdict_counts: tally.verdicts,
    auto_verdict_counts: tally.autoVerdicts,
    user_verdict_counts: tally.userVerdicts,
    confidence_counts: tally.confidences,
    precise_belief_claims: coverage.claims,
    precise_beliefs_verified: coverage.verified,
    precise_belief_coverage: coverage.coverage,
    claim_verification_status_counts: claimStatusCounts,
  };
}

// ── computeVerificationDiagnostics sub-computations (t/2654) ──

/** Bump a count bucket — the `counts[key] = (counts[key] ?? 0) + 1` idiom in one place. */
function bump(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

interface FactCheckTally {
  verdicts: Record<string, number>;
  autoVerdicts: Record<string, number>;
  userVerdicts: Record<string, number>;
  confidences: Record<string, number>;
  auto: number;
  user: number;
}

function tallyFactCheckVerdicts(factChecks: TranscriptEntry[]): FactCheckTally {
  const tally: FactCheckTally = { verdicts: {}, autoVerdicts: {}, userVerdicts: {}, confidences: {}, auto: 0, user: 0 };
  for (const fc of factChecks) {
    const meta = (fc.metadata ?? {}) as Record<string, unknown>;
    const verdict = (meta.verdict as string | undefined) ?? 'unknown';
    bump(tally.verdicts, verdict);
    if ((meta.source as string | undefined) === 'auto') {
      tally.auto++;
      bump(tally.autoVerdicts, verdict);
    } else {
      tally.user++;
      bump(tally.userVerdicts, verdict);
    }
    const confidence = meta.confidence as string | undefined;
    if (confidence) bump(tally.confidences, confidence);
  }
  return tally;
}

/** Coverage: how many precise Belief claims in the argument network got verified. */
function preciseBeliefCoverage(session: DebateSession): { claims: number; verified: number; coverage: number } {
  const anNodes = session.argument_network?.nodes ?? [];
  const preciseBeliefs = anNodes.filter(
    (n: { bdi_category?: string; specificity?: string }) =>
      n.bdi_category === 'belief' && n.specificity === 'precise',
  );
  const verifiedPreciseBeliefs = preciseBeliefs.filter(
    (n: { verification_status?: string }) =>
      n.verification_status && n.verification_status !== 'pending',
  );
  return {
    claims: preciseBeliefs.length,
    verified: verifiedPreciseBeliefs.length,
    coverage: preciseBeliefs.length > 0
      ? verifiedPreciseBeliefs.length / preciseBeliefs.length
      : 0,
  };
}

function tallyClaimStatuses(anNodes: { verification_status?: string }[]): Record<string, number> {
  const claimStatusCounts: Record<string, number> = {};
  for (const n of anNodes) {
    // Read-time alias shim: bucket legacy 'verified' under 'supported' in the counts.
    const s = n.verification_status ? normalizeVerdict(n.verification_status) : 'unchecked';
    bump(claimStatusCounts, s);
  }
  return claimStatusCounts;
}

// ── Harvest output ───────────────────────────────────────

export function buildHarvestOutput(
  session: DebateSession,
  getNodeLabel: (id: string) => string | null,
  allNodeIds: Set<string>,
  camps: CampSlice,   // t/2778: the harvest's camps are the topic's
): object {
  const degradedTurnIds = session.transcript
    .filter(e => e.degraded)
    .map(e => e.id);

  return {
    debate_id: session.id,
    debate_title: session.title,
    conflicts: extractConflictCandidates(session),
    steelmans: extractSteelmanCandidates(session, getNodeLabel, camps),
    debate_refs: extractDebateRefCandidates(session, getNodeLabel),
    verdicts: extractVerdictCandidates(session),
    concepts: extractConceptCandidates(session, allNodeIds, camps),
    degraded_turn_ids: degradedTurnIds.length > 0 ? degradedTurnIds : undefined,
  };
}
