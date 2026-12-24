// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Output formatters for the CLI debate runner.
 * Slug generation, Markdown export, diagnostics/harvest output builders.
 */

import type { DebateSession, SpeakerId, TranscriptEntry } from './types.js';
import { POVER_INFO, normalizeVerdict } from './types.js';
import { orderSynthesisLists } from './synthesisOrder.js';
import { synthesisBrief, hasStructuredSynthesis } from './synthesisBrief.js';
import { factCheckExportView, factCheckSummaryText } from './factCheckExport.js';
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

function speakerLabel(speaker: string): string {
  if (speaker === 'user') return 'Moderator';
  if (speaker === 'system') return 'System';
  const info = POVER_INFO[speaker as Exclude<SpeakerId, 'user'>];
  return info ? `${info.label} (${info.pov})` : speaker;
}

function formatMarkdownHeader(session: DebateSession): string[] {
  return [
    `# Debate: ${session.title}`,
    '',
    `**Date:** ${session.created_at.slice(0, 10)} | **Model:** ${session.debate_model ?? 'default'} | **Protocol:** ${session.protocol_id ?? 'structured'}`,
    `**Debaters:** ${session.active_povers.filter(p => p !== 'user').map(p => speakerLabel(p)).join(', ')}`,
    '',
    '## Topic',
    '',
    session.topic.final,
  ];
}

function formatRefinedTopic(session: DebateSession): string[] {
  if (!session.topic.refined || session.topic.refined === session.topic.original) return [''];
  return ['', `*Original:* ${session.topic.original}`, `*Refined:* ${session.topic.refined}`, ''];
}

function formatOpeningEntries(entries: TranscriptEntry[]): string[] {
  if (entries.length === 0) return [];
  const lines = ['## Opening Statements', ''];
  for (const entry of entries) {
    lines.push(`### ${speakerLabel(entry.speaker)}`, '', entry.content, '');
    if (entry.taxonomy_refs.length > 0) {
      lines.push(`*Taxonomy refs:* ${entry.taxonomy_refs.map(r => `\`${r.node_id}\``).join(', ')}`, '');
    }
  }
  return lines;
}

function debateEntryHeading(entry: TranscriptEntry): string {
  if (entry.type === 'question') return '### Moderator';
  if (entry.type === 'probing') return '### Probing Questions';
  const target = entry.addressing ? ` → ${speakerLabel(entry.addressing as string)}` : '';
  return `### ${speakerLabel(entry.speaker)}${target}`;
}

function formatDebateEntry(entry: TranscriptEntry): string[] {
  const lines = [debateEntryHeading(entry)];
  const meta = entry.metadata as Record<string, unknown> | undefined;
  const focusPoint = meta?.focus_point as string | undefined;
  if (focusPoint) {
    lines.push(`\\textcolor{NavyBlue}{\\textit{Focus: ${focusPoint.replace(/[\\{}]/g, '\\$&')}}}`, '');
  }
  lines.push('');
  if (entry.type === 'probing') {
    for (const question of entry.content.split(/\n(?=\*?\d+\.\s)/)) {
      lines.push(question.trim().replace(/\\/g, '\\\\').replace(/@/g, '\\@'), '');
    }
  } else {
    lines.push(entry.content.replace(/\\/g, '\\\\').replace(/@/g, '\\@'), '');
  }
  if (entry.taxonomy_refs.length > 0) {
    lines.push(`*Refs:* ${entry.taxonomy_refs.map(r => `\`${r.node_id}\``).join(', ')}`, '');
  }
  if (entry.policy_refs && entry.policy_refs.length > 0) {
    lines.push(`*Policy refs:* ${entry.policy_refs.map(r => `\`${typeof r === 'string' ? r : r.policy_id}\``).join(', ')}`, '');
  }
  return lines;
}

function formatDebateEntries(entries: TranscriptEntry[]): string[] {
  if (entries.length === 0) return [];
  return ['## Debate', '', ...entries.flatMap(formatDebateEntry)];
}

function formatSynthesisEntry(session: DebateSession, entry?: TranscriptEntry): string[] {
  if (!entry) return [];
  const lines = ['## Synthesis', ''];
  const rawSynth = (entry.metadata as Record<string, unknown>)?.synthesis as Record<string, unknown> | undefined;
  const synthData = orderSynthesisLists(rawSynth);
  if (synthData && hasStructuredSynthesis(synthData)) {
    lines.push(...synthesisBrief(synthData, { debaters: session.active_povers, topic: session.topic?.final, argumentNetwork: session.argument_network, transcriptIds: session.transcript?.map(e => e.id) }, { level: 3 }), '');
  } else {
    lines.push(entry.content, '');
  }
  return lines;
}

function formatFactCheckEntries(entries: TranscriptEntry[]): string[] {
  if (entries.length === 0) return [];
  const counts: Record<string, number> = {};
  for (const entry of entries) {
    const label = factCheckExportView(entry).label;
    counts[label] = (counts[label] ?? 0) + 1;
  }
  const summary = Object.entries(counts).map(([label, count]) => `${count} ${label}`).join(', ');
  const lines = ['## Fact Checks', '', `*${entries.length} check${entries.length === 1 ? '' : 's'}: ${summary}*`, ''];
  for (const entry of entries) {
    const meta = entry.metadata as Record<string, unknown> | undefined;
    const { label, text } = factCheckSummaryText(entry);
    const source = (meta?.source as string | undefined) === 'auto' ? 'auto' : 'user';
    const confidence = meta?.confidence ? ` (confidence: ${meta.confidence})` : '';
    lines.push(`- **${label}** _[${source}]_${confidence}: ${text}`);
  }
  lines.push('');
  return lines;
}

export function formatDebateMarkdown(session: DebateSession): string {
  const openings = session.transcript.filter(e => e.type === 'opening');
  const debates = session.transcript.filter(e => e.type === 'statement' || e.type === 'question' || e.type === 'probing');
  const synthesis = session.transcript.find(e => e.type === 'concluding');
  const factChecks = session.transcript.filter(e => e.type === 'fact-check');
  return [
    ...formatMarkdownHeader(session),
    ...formatRefinedTopic(session),
    ...formatOpeningEntries(openings),
    ...formatDebateEntries(debates),
    ...formatSynthesisEntry(session, synthesis),
    ...formatFactCheckEntries(factChecks),
  ].join('\n');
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
function incrementCount(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function collectFactCheckDiagnostics(factChecks: TranscriptEntry[]) {
  const verdictCounts: Record<string, number> = {};
  const autoVerdictCounts: Record<string, number> = {};
  const userVerdictCounts: Record<string, number> = {};
  const confidenceCounts: Record<string, number> = {};
  let autoChecks = 0;
  let userChecks = 0;
  for (const entry of factChecks) {
    const meta = (entry.metadata ?? {}) as Record<string, unknown>;
    const verdict = (meta.verdict as string | undefined) ?? 'unknown';
    const source = (meta.source as string | undefined) === 'auto' ? 'auto' : 'user';
    const confidence = meta.confidence as string | undefined;
    incrementCount(verdictCounts, verdict);
    if (source === 'auto') {
      autoChecks++;
      incrementCount(autoVerdictCounts, verdict);
    } else {
      userChecks++;
      incrementCount(userVerdictCounts, verdict);
    }
    if (confidence) incrementCount(confidenceCounts, confidence);
  }
  return { verdictCounts, autoVerdictCounts, userVerdictCounts, confidenceCounts, autoChecks, userChecks };
}

function collectClaimStatusCounts(nodes: { verification_status?: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const node of nodes) {
    const status = node.verification_status ? normalizeVerdict(node.verification_status) : 'unchecked';
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return counts;
}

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
  const {
    verdictCounts, autoVerdictCounts, userVerdictCounts, confidenceCounts, autoChecks, userChecks,
  } = collectFactCheckDiagnostics(factChecks);

  // Coverage: how many precise Belief claims in the argument network got verified
  const anNodes = session.argument_network?.nodes ?? [];
  const preciseBeliefs = anNodes.filter(
    (n: { bdi_category?: string; specificity?: string }) =>
      n.bdi_category === 'belief' && n.specificity === 'precise',
  );
  const verifiedPreciseBeliefs = preciseBeliefs.filter(
    (n: { verification_status?: string }) =>
      n.verification_status && n.verification_status !== 'pending',
  );
  const claimStatusCounts = collectClaimStatusCounts(anNodes as { verification_status?: string }[]);

  return {
    total_checks: factChecks.length,
    auto_checks: autoChecks,
    user_checks: userChecks,
    verdict_counts: verdictCounts,
    auto_verdict_counts: autoVerdictCounts,
    user_verdict_counts: userVerdictCounts,
    confidence_counts: confidenceCounts,
    precise_belief_claims: preciseBeliefs.length,
    precise_beliefs_verified: verifiedPreciseBeliefs.length,
    precise_belief_coverage: preciseBeliefs.length > 0
      ? verifiedPreciseBeliefs.length / preciseBeliefs.length
      : 0,
    claim_verification_status_counts: claimStatusCounts,
  };
}

// ── Harvest output ───────────────────────────────────────

export function buildHarvestOutput(
  session: DebateSession,
  getNodeLabel: (id: string) => string | null,
  allNodeIds: Set<string>,
): object {
  const degradedTurnIds = session.transcript
    .filter(e => e.degraded)
    .map(e => e.id);

  return {
    debate_id: session.id,
    debate_title: session.title,
    conflicts: extractConflictCandidates(session),
    steelmans: extractSteelmanCandidates(session, getNodeLabel),
    debate_refs: extractDebateRefCandidates(session, getNodeLabel),
    verdicts: extractVerdictCandidates(session),
    concepts: extractConceptCandidates(session, allNodeIds),
    degraded_turn_ids: degradedTurnIds.length > 0 ? degradedTurnIds : undefined,
  };
}
