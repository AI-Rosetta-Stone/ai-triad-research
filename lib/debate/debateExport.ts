// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Pure-function debate export converters (no platform dependencies).
 * Used by both Electron (main process) and web (browser) builds.
 */

import { orderSynthesisLists } from './synthesisOrder.js';
import { stripRestorePoint } from './restorePoint.js';
import { assertExportTopic } from './sessionTopic.js';
import { debateRoleLabel } from './debateRoleLabel.js';
import { cleanLegacySynthesis } from './synthesisReaderText.js';
import { synthesisBrief, hasStructuredSynthesis } from './synthesisBrief.js';
import { synthesisWriterLine } from './synthesisWriterLine.js';
import { factCheckExportLines } from './factCheckExport.js';
import { citedSourceLines } from './sourcesCited.js';
import type { CampSlice } from './campSlice.js';

// ── Minimal types (avoids importing full renderer types) ──

interface TaxonomyRef {
  node_id: string;
  relevance: string;
}

interface TranscriptEntry {
  id: string;
  timestamp: string;
  type: string;
  speaker: string;
  content: string;
  taxonomy_refs: TaxonomyRef[];
  metadata?: Record<string, unknown>;
  addressing?: string;
  status?: string;
}

export interface ExportableDebateSession {
  /** A snapshot of the debate before the first delete (t/2471). May be on a session passed in; every export strips it and prints none of it. */
  restore_point?: unknown;
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  /** t/2855: the topic the debate was run under; absent in older debates. */
  topic_id?: string;
  phase: string;
  topic: { original: string; refined?: string | null; final?: string };
  active_povers: string[];
  user_is_pover: boolean;
  transcript: TranscriptEntry[];
  /** Source titles, links, authors and dates the debate stores, and its per-turn record of the sources used (t/3773). */
  doc_meta?: Record<string, { title: string; resolved_url?: string | null; authors?: string[]; date_published?: string }>;
  diagnostics?: unknown;
  /** The debate's argument network, for the synthesis brief's Strongest arguments (t/827). */
  argument_network?: { nodes?: unknown; edges?: unknown } | null;
  synthesis?: {
    areas_of_agreement?: unknown[];
    areas_of_disagreement?: unknown[];
    unresolved_questions?: string[];
    summary?: string;
  };
}

export type DebateExportFormat = 'json' | 'markdown' | 'text' | 'pdf' | 'package';

/** The topic's source marks (t/3454), in the shape `get-source-marks` answers with status 'marks'. */
export interface ExportSourceMarks {
  noSourceNodeIds: readonly string[];
  /** Node id to the number of documents it cites, for cited nodes no passage evidences yet. The hosted site sends none (D-148). */
  citedDocumentCounts?: Readonly<Record<string, number>>;
}

export interface DebateExportOptions {
  /** Include the per-turn taxonomy refs list. Default: true. */
  includeTaxonomyRefs?: boolean;
  /** Include the relevance/reasoning text alongside each taxonomy ref. Default: true.
   *  Has no effect when includeTaxonomyRefs is false. */
  includeReasoning?: boolean;
  /** The debate topic's camps (t/2778, PA t/2778#33): the synthesis brief keeps the topic's debaters, with its labels. Each app edge passes
   *  its own topic. */
  camps: CampSlice;
  /** Marks the taxonomy refs whose node has no source (docs/ux/new-topic-flow.md 8.1). Absent: no marks, as on a topic with them off. */
  sourceMarks?: ExportSourceMarks;
}

/** " (No source)" or " (Cited, not yet evidenced)" after a referenced node's id; '' for any other node. */
function sourceMarkOf(nodeId: string, marks: ExportSourceMarks | undefined): string {
  if (marks?.noSourceNodeIds.includes(nodeId)) return ' (No source)';
  return marks?.citedDocumentCounts && Object.hasOwn(marks.citedDocumentCounts, nodeId) ? ' (Cited, not yet evidenced)' : '';
}

function resolveOptions(options: DebateExportOptions): Required<Omit<DebateExportOptions, 'sourceMarks'>> & Pick<DebateExportOptions, 'sourceMarks'> {
  return {
    includeTaxonomyRefs: options.includeTaxonomyRefs ?? true,
    includeReasoning: options.includeReasoning ?? true,
    camps: options.camps,
    sourceMarks: options.sourceMarks,
  };
}

/** Said at the top of every text, Markdown and HTML export (t/3784, Design t/3774#3: these exact words). */
export const AI_DEBATERS_LINE = 'The debaters are AI. This is not advice or reporting.';

// ── Speaker labels ──

const SPEAKER_LABELS: Record<string, string> = {
  accelerationist: 'Accelerationist',
  safetyist: 'Safetyist',
  skeptic: 'Skeptic',
  user: 'User',
};

function speakerName(speaker: string): string {
  return SPEAKER_LABELS[speaker] || speaker;
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

/** One transcript entry's body in the text export. A fact check's verdict lives in metadata, not content (t/771). */
function textEntryBody(entry: TranscriptEntry, session: ExportableDebateSession, camps: CampSlice): string[] {
  if (entry.type === 'fact-check') return factCheckExportLines(entry, 'text');
  return synthesisEntryBrief(entry, session, 'text', camps) ?? [entry.content];
}

/** Under the session-level synthesis heading: who wrote it, when not the debate's own model (t/3745). */
function pushWriterLine(lines: string[], session: ExportableDebateSession): void {
  const writer = synthesisWriterLine(session.transcript?.find(e => e.type === 'concluding'));
  if (writer) lines.push('', writer);
}

/** The transcript without the openings the person stopped before they said anything (t/3774). */
function printedEntries(session: ExportableDebateSession): TranscriptEntry[] {
  return session.transcript.filter(e => e.status !== 'stopped');
}

/** The cited-source list under its heading (t/3773); nothing when the debate cites none. */
function pushSources(lines: string[], session: ExportableDebateSession, heading: string[]): void {
  const sources = citedSourceLines(session);
  if (sources.length > 0) lines.push(...heading, ...sources);
}

/**
 * t/810: a synthesis entry with structured data exports as the brief, in the synthesis panel's sections and
 * order. An older entry with no structured data, or none the brief can show, keeps its stored content.
 */
function synthesisEntryBrief(entry: TranscriptEntry, session: ExportableDebateSession, format: 'markdown' | 'text', camps: CampSlice): string[] | null {
  if (entry.type !== 'concluding') return null; // the engine's synthesis entry (formatters.ts, the panel)
  const raw = (entry.metadata as Record<string, unknown> | undefined)?.synthesis;
  const writer = synthesisWriterLine(entry);
  const under = writer ? [writer, ''] : [];
  if (!hasStructuredSynthesis(raw)) return writer ? [...under, entry.content] : null;
  const ordered = orderSynthesisLists(raw as Record<string, unknown>);
  return [...under, ...synthesisBrief(ordered, { debaters: session.active_povers, topic: session.topic.final, argumentNetwork: session.argument_network, transcriptIds: session.transcript?.map(e => e.id), camps }, { level: 4, format })];
}

/** One transcript entry's body in the Markdown export. A fact check's verdict lives in metadata, not content (t/771). */
function markdownEntryBody(entry: TranscriptEntry, session: ExportableDebateSession, camps: CampSlice): string[] {
  if (entry.type === 'fact-check') return factCheckExportLines(entry, 'markdown');
  const brief = synthesisEntryBrief(entry, session, 'markdown', camps);
  if (brief) return brief;
  if (entry.speaker === 'system') return [`> *${entry.content}*`];
  return [`**${speakerName(entry.speaker)}:**`, '', entry.content];
}

/** The `[Speaker — Kind]` heading of a text-export entry: a debate role (t/2461, never 'System') for an entry no camp and no person wrote, else the speaker and the type's label. */
function entryHeading(entry: TranscriptEntry): string {
  const role = debateRoleLabel(entry);
  if (!role) return `${speakerName(entry.speaker)} — ${entryTypeLabel(entry.type)}`;
  return role.kind ? `${role.speaker} — ${role.kind}` : role.speaker;
}

function entryTypeLabel(type: string): string {
  const map: Record<string, string> = {
    opening: 'Opening Statement',
    statement: 'Statement',
    question: 'Question',
    answer: 'Answer',
    clarification: 'Clarification',
    synthesis: 'Synthesis',
    concluding: 'Synthesis',
    probing: 'Probing Questions',
    'fact-check': 'Fact Check',
  };
  return map[type] || type;
}

// ═══════════════════════════════════════════════════════════════════════════════
// Plain Text
// ═══════════════════════════════════════════════════════════════════════════════

export function debateToText(input: ExportableDebateSession, options: DebateExportOptions): string {
  const session = stripRestorePoint(input);
  const opts = resolveOptions(options);
  const lines: string[] = [];
  const sep = '='.repeat(72);
  const thinSep = '-'.repeat(72);

  lines.push(sep);
  lines.push(`  ${session.title}`);
  lines.push(sep);
  lines.push('', AI_DEBATERS_LINE, '');
  lines.push(`Topic: ${session.topic.final || session.topic.refined || session.topic.original}`);
  lines.push(`Date: ${formatTimestamp(session.created_at)}`);
  lines.push(`Phase: ${session.phase}`);
  lines.push(`Debaters: ${session.active_povers.map(speakerName).join(', ')}`);
  lines.push('');
  lines.push(thinSep);
  lines.push('  TRANSCRIPT');
  lines.push(thinSep);

  for (const entry of printedEntries(session)) {
    lines.push('');
    lines.push(`[${entryHeading(entry)}]`);
    lines.push('');
    lines.push(...textEntryBody(entry, session, opts.camps));

    if (opts.includeTaxonomyRefs && entry.taxonomy_refs && entry.taxonomy_refs.length > 0) {
      lines.push('');
      lines.push('  Taxonomy refs:');
      for (const ref of entry.taxonomy_refs) {
        const rel = opts.includeReasoning && ref.relevance ? ` — ${ref.relevance}` : '';
        lines.push(`    [${ref.node_id}]${sourceMarkOf(ref.node_id, opts.sourceMarks)}${rel}`);
      }
    }
  }

  if (session.synthesis) {
    // t/1926: the file exports read the same cleaned text the card does (no claim ids, no pipeline meta-text).
    const clean = cleanLegacySynthesis(session.synthesis);
    // t/769: the same relevance order the synthesis card shows.
    const synth = orderSynthesisLists(clean as unknown as Record<string, unknown>) as unknown as typeof session.synthesis;
    lines.push('');
    lines.push(thinSep);
    lines.push('  SYNTHESIS');
    lines.push(thinSep);
    pushWriterLine(lines, session);

    if (clean.summary) {
      lines.push('');
      lines.push(clean.summary);
    }

    if (synth.areas_of_agreement && synth.areas_of_agreement.length > 0) {
      lines.push('');
      lines.push('Areas of Agreement:');
      for (const item of synth.areas_of_agreement) {
        lines.push(`  - ${typeof item === 'string' ? item : JSON.stringify(item)}`);
      }
    }

    if (synth.areas_of_disagreement && synth.areas_of_disagreement.length > 0) {
      lines.push('');
      lines.push('Areas of Disagreement:');
      for (const item of synth.areas_of_disagreement) {
        lines.push(`  - ${typeof item === 'string' ? item : JSON.stringify(item)}`);
      }
    }

    if (clean.unresolved_questions && clean.unresolved_questions.length > 0) {
      lines.push('');
      lines.push('Unresolved Questions:');
      for (const q of clean.unresolved_questions) {
        lines.push(`  - ${q}`);
      }
    }
  }

  pushSources(lines, session, ['', thinSep, '  SOURCES CITED', thinSep, '']);

  lines.push('');
  lines.push(sep);
  lines.push('');

  return lines.join('\n');
}

// ═══════════════════════════════════════════════════════════════════════════════
// Markdown
// ═══════════════════════════════════════════════════════════════════════════════

/** The topic the exporter holds: the camps' topic id (t/2855; the camps are required since t/2778 condition 1). */
function readerTopicOf(options: DebateExportOptions): string {
  return options.camps.id;
}

export function debateToMarkdown(input: ExportableDebateSession, options: DebateExportOptions): string {
  const session = stripRestorePoint(input);
  assertExportTopic(session, readerTopicOf(options), 'debateToMarkdown');
  const opts = resolveOptions(options);
  const lines: string[] = [];

  lines.push(`# ${session.title}`);
  lines.push('', AI_DEBATERS_LINE, '');
  lines.push(`**Topic:** ${session.topic.final || session.topic.refined || session.topic.original}`);
  lines.push(`**Date:** ${formatTimestamp(session.created_at)}`);
  lines.push(`**Phase:** ${session.phase}`);
  lines.push(`**Debaters:** ${session.active_povers.map(speakerName).join(', ')}`);
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## Transcript');

  let currentType = '';
  for (const entry of printedEntries(session)) {
    if (entry.type !== currentType && entry.type !== 'system') {
      currentType = entry.type;
      lines.push('');
      lines.push(`### ${entryTypeLabel(entry.type)}`);
    }

    lines.push('');
    lines.push(...markdownEntryBody(entry, session, opts.camps));

    if (opts.includeTaxonomyRefs && entry.taxonomy_refs && entry.taxonomy_refs.length > 0) {
      lines.push('');
      const refs = entry.taxonomy_refs.map(r => {
        const rel = opts.includeReasoning && r.relevance ? `: ${r.relevance}` : '';
        return `\`${r.node_id}\`${sourceMarkOf(r.node_id, opts.sourceMarks)}${rel}`;
      });
      lines.push(`> **Taxonomy refs:** ${refs.join(' | ')}`);
    }
  }

  if (session.synthesis) {
    // t/1926: the file exports read the same cleaned text the card does (no claim ids, no pipeline meta-text).
    const clean = cleanLegacySynthesis(session.synthesis);
    // t/769: the same relevance order the synthesis card shows.
    const synth = orderSynthesisLists(clean as unknown as Record<string, unknown>) as unknown as typeof session.synthesis;
    lines.push('');
    lines.push('---');
    lines.push('');
    lines.push('## Synthesis');
    pushWriterLine(lines, session);

    if (clean.summary) {
      lines.push('');
      lines.push(clean.summary);
    }

    if (synth.areas_of_agreement && synth.areas_of_agreement.length > 0) {
      lines.push('');
      lines.push('### Areas of Agreement');
      lines.push('');
      for (const item of synth.areas_of_agreement) {
        lines.push(`- ${typeof item === 'string' ? item : JSON.stringify(item)}`);
      }
    }

    if (synth.areas_of_disagreement && synth.areas_of_disagreement.length > 0) {
      lines.push('');
      lines.push('### Areas of Disagreement');
      lines.push('');
      for (const item of synth.areas_of_disagreement) {
        lines.push(`- ${typeof item === 'string' ? item : JSON.stringify(item)}`);
      }
    }

    if (clean.unresolved_questions && clean.unresolved_questions.length > 0) {
      lines.push('');
      lines.push('### Unresolved Questions');
      lines.push('');
      for (const q of clean.unresolved_questions) {
        lines.push(`- ${q}`);
      }
    }
  }

  pushSources(lines, session, ['', '---', '', '## Sources cited', '']);

  lines.push('');

  return lines.join('\n');
}

// ═══════════════════════════════════════════════════════════════════════════════
// HTML (for PDF rendering in both Electron and browser)
// ═══════════════════════════════════════════════════════════════════════════════

/** A link's end: sentence punctuation and a closing bracket with no opening one belong to the text around it. */
function linkOf(found: string): { url: string; rest: string } {
  let url = found.replace(/[.,;:!?\]*]+$/, '');
  while (url.endsWith(')') && url.split('(').length < url.split(')').length) url = url.slice(0, -1).replace(/[.,;:!?\]*]+$/, '');
  return { url, rest: found.slice(url.length) };
}

export function markdownToHtml(md: string): string {
  let html = md
    .replaceAll('\u0000', '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // Web addresses are set aside while the markdown rules run, so their * and _ stay as written (t/3773). The text is
  // already escaped and a quote mark ends the address, so it cannot leave the href.
  const links: string[] = [];
  html = html.replace(/https?:\/\/(?:(?!&lt;|&gt;)[^\s"`|<*])(?:(?!&lt;|&gt;|\*\*)[^\s"`|<])*/g, found => {
    const { url, rest } = linkOf(found);
    links.push(url);
    return `\u0000${links.length - 1}\u0000${rest}`;
  });

  // Restore markdown syntax that uses > and *
  html = html.replace(/^&gt;\s?(.*)$/gm, '<blockquote>$1</blockquote>');
  html = html.replace(/<\/blockquote>\n<blockquote>/g, '\n');

  // Headers
  html = html.replace(/^#### (.+)$/gm, '<h4>$1</h4>');
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');

  // Horizontal rules
  html = html.replace(/^---$/gm, '<hr>');

  // Bold + italic
  html = html.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');

  // Inline code
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

  // Unordered lists
  html = html.replace(/^- (.+)$/gm, '<li>$1</li>');
  html = html.replace(/(<li>.*<\/li>\n?)+/g, (match) => `<ul>${match}</ul>`);

  // Paragraphs
  html = html.replace(/\n{2,}/g, '\n\n');
  const blocks = html.split('\n\n');
  html = blocks.map(block => {
    const trimmed = block.trim();
    if (!trimmed) return '';
    if (/^<(?:h[1-6]|ul|ol|li|blockquote|hr|table|div|p)/.test(trimmed)) return trimmed;
    return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
  }).join('\n');

  // eslint-disable-next-line no-control-regex -- the marker set above
  return html.replace(/\u0000(\d+)\u0000/g, (_, i) => `<a href="${links[Number(i)]}">${links[Number(i)]}</a>`);
}

const PDF_STYLES = `
  @page { margin: 1in; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif;
    font-size: 11pt;
    line-height: 1.6;
    color: #222;
    max-width: 100%;
  }
  h1 { font-size: 18pt; margin-top: 0; border-bottom: 2px solid #333; padding-bottom: 6px; }
  h2 { font-size: 14pt; margin-top: 24px; color: #444; border-bottom: 1px solid #ccc; padding-bottom: 4px; }
  h3 { font-size: 12pt; margin-top: 18px; color: #555; }
  h4 { font-size: 11pt; margin-top: 14px; color: #555; }
  p { margin: 8px 0; }
  strong { color: #111; }
  code {
    background: #f0f0f0; padding: 1px 5px; border-radius: 3px;
    font-family: 'SF Mono', Menlo, Consolas, monospace; font-size: 0.9em;
  }
  blockquote {
    margin: 8px 0; padding: 6px 12px; border-left: 3px solid #ccc;
    background: #f9f9f9; color: #555; font-size: 0.95em;
  }
  hr { border: none; border-top: 1px solid #ddd; margin: 20px 0; }
  ul { padding-left: 20px; }
  li { margin: 4px 0; }
`;

/** Build a full HTML document from a debate session (for PDF rendering). */
export function debateToHtml(session: ExportableDebateSession, options: DebateExportOptions): string {
  const md = debateToMarkdown(session, options);
  const bodyHtml = markdownToHtml(md);
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>${PDF_STYLES}</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

/** Generate a safe filename slug from a debate title. */
export function debateExportFilename(title: string, ext: string): string {
  const slug = (title || 'debate')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .substring(0, 60);
  return `${slug}.${ext}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// Package (ZIP containing JSON + Markdown + PDF + Diagnostics)
// ═══════════════════════════════════════════════════════════════════════════════

export interface PackageOptions extends DebateExportOptions {
  /** Generate PDF buffer — platform-specific, provided by caller. */
  generatePdf?: (session: ExportableDebateSession) => Promise<Uint8Array>;
}

/**
 * Build a ZIP package containing the debate in multiple formats plus diagnostics.
 * Returns the zip as a Uint8Array suitable for saving to disk or triggering a download.
 */
export async function debateToPackage(
  session: ExportableDebateSession & { diagnostics?: unknown },
  options: PackageOptions,
): Promise<Uint8Array> {
  // @ts-ignore — jszip types available at runtime via taxonomy-editor/node_modules
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();

  const slug = debateExportFilename(session.title, '').replace(/\.$/, '');

  // JSON — full session data
  zip.file(`${slug}.json`, JSON.stringify(stripRestorePoint(session), null, 2) + '\n'); // t/2471: the restore point carries deleted text and never leaves in an export

  // Markdown
  zip.file(`${slug}.md`, debateToMarkdown(session, options));

  // PDF (if platform provides a generator)
  if (options?.generatePdf) {
    try {
      const pdfBytes = await options.generatePdf(session);
      zip.file(`${slug}.pdf`, pdfBytes);
    } catch {
      // PDF generation failed — include HTML fallback instead
      zip.file(`${slug}.html`, debateToHtml(session, options));
    }
  } else {
    // No PDF generator available — include printable HTML
    zip.file(`${slug}.html`, debateToHtml(session, options));
  }

  // Diagnostics — comprehensive: merge all diagnostic-relevant session fields
  const fullSession = session as unknown as Record<string, unknown>;
  const fullDiagnostics: Record<string, unknown> = {};
  if (session.diagnostics) fullDiagnostics.diagnostics = session.diagnostics;
  if (fullSession.turn_validations) fullDiagnostics.turn_validations = fullSession.turn_validations;
  if (fullSession.extraction_summary) fullDiagnostics.extraction_summary = fullSession.extraction_summary;
  if (fullSession.argument_network) fullDiagnostics.argument_network = fullSession.argument_network;
  if (fullSession.commitments) fullDiagnostics.commitments = fullSession.commitments;
  if (fullSession.qbaf_timeline) fullDiagnostics.qbaf_timeline = fullSession.qbaf_timeline;
  if (fullSession.dialectic_traces) fullDiagnostics.dialectic_traces = fullSession.dialectic_traces;
  if (fullSession.convergence_radar) fullDiagnostics.convergence_radar = fullSession.convergence_radar;
  if (fullSession.convergence_signals) fullDiagnostics.convergence_signals = fullSession.convergence_signals;
  if (fullSession.process_rewards) fullDiagnostics.process_rewards = fullSession.process_rewards;
  if (Object.keys(fullDiagnostics).length > 0) {
    zip.file(`${slug}-diagnostics.json`, JSON.stringify(fullDiagnostics, null, 2) + '\n');
  }

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
