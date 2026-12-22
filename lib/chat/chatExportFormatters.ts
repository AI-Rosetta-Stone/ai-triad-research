// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Pure-function chat export converters (no platform dependencies).
 * Used by both Electron (main process) and web (browser) builds.
 */

import { markdownToHtml } from '../debate/debateExport.js';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';

// ── Minimal types (avoids importing renderer types) ──

interface TaxonomyRef {
  node_id: string;
  label?: string;
  relevance: string;
}

export interface ChatExportEntry {
  id: string;
  timestamp: string;
  speaker: string;
  content: string;
  taxonomy_refs: TaxonomyRef[];
  metadata?: Record<string, unknown>;
}

export type ChatExportMode = 'brainstorm' | 'inform' | 'decide';
/** A camp key of the topic being exported (t/2758: no longer a closed union of the AI camps). */
export type ChatExportPov = string;

export interface ChatExportOptions {
  title: string;
  mode: ChatExportMode;
  pov: ChatExportPov;
  /** The topic whose camps label and colour the export. Default: the built-in AI topic. */
  topic?: TopicContext;
  /**
   * chatToPrintHtml only (t/2486): the origin the taxonomy pages live at (http or https, no trailing slash needed). A reference whose id has a camp prefix becomes a link to
   * `{baseUrl}/taxonomy/{pov}/{nodeId}`; with no baseUrl, or one that is not http(s), every reference stays plain text.
   */
  baseUrl?: string;
  /** chatToPrintHtml only: the node's title for a reference that carries no label of its own. */
  nodeTitle?: (nodeId: string) => string | undefined;
}

const MODE_LABELS: Record<ChatExportMode, string> = {
  brainstorm: 'Brainstorm',
  inform: 'Inform',
  decide: 'Decide',
};

/** Print colours by camp position (the export's own palette, not the topic's screen colours). */
const PRINT_COLORS = ['#2563eb', '#dc2626', '#7c3aed'];
const SPEAKER_COLORS: Record<string, string> = { system: '#6b7280', user: '#059669' };

const topicOf = (options: Pick<ChatExportOptions, 'topic'>): TopicContext => options.topic ?? BUILTIN_AI_CONTEXT;
const povLabel = (options: ChatExportOptions): string => topicOf(options).campByKey(options.pov)?.label ?? options.pov;
const speakerColor = (speaker: string, ctx: TopicContext): string => {
  const i = ctx.campKeys.indexOf(speaker);
  return SPEAKER_COLORS[speaker] ?? (i >= 0 ? PRINT_COLORS[i] : undefined) ?? '#222';
};

function slugify(text: string, maxLen = 60): string {
  return (text || 'untitled')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .substring(0, maxLen) || 'untitled';
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  } catch { /* telemetry — silent by design: invalid date strings fall back to raw ISO */
    return iso;
  }
}

function speakerLabel(speaker: string, ctx: TopicContext): string {
  return ctx.campByKey(speaker)?.label ?? speaker.charAt(0).toUpperCase() + speaker.slice(1);
}

function headerBlock(options: ChatExportOptions, entryCount: number, sep: string): string[] {
  const lines: string[] = [];
  lines.push(sep);
  lines.push(options.title || 'Untitled Chat');
  lines.push(`Perspective: ${povLabel(options)}  |  Mode: ${MODE_LABELS[options.mode] ?? options.mode}`);
  lines.push(`Exported: ${new Date().toLocaleDateString()}  |  ${entryCount} ${entryCount === 1 ? 'message' : 'messages'}`);
  lines.push(sep);
  return lines;
}

export function chatToMarkdown(entries: ChatExportEntry[], options: ChatExportOptions): string {
  const lines: string[] = [];

  lines.push(`# ${options.title || 'Untitled Chat'}`);
  lines.push('');
  lines.push(`**Perspective:** ${povLabel(options)}  ·  **Mode:** ${MODE_LABELS[options.mode] ?? options.mode}`);
  lines.push(`**Exported:** ${new Date().toLocaleDateString()}  ·  ${entries.length} ${entries.length === 1 ? 'message' : 'messages'}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const entry of entries) {
    const label = speakerLabel(entry.speaker, topicOf(options));
    const time = formatDate(entry.timestamp);
    lines.push(`### ${label} — ${time}`);
    lines.push('');
    lines.push(entry.content);

    if (entry.taxonomy_refs.length > 0) {
      lines.push('');
      const refs = entry.taxonomy_refs
        .map(r => `${r.node_id}${r.label ? ` "${r.label}"` : ''}`)
        .join(', ');
      lines.push(`> refs: ${refs}`);
    }

    lines.push('');
  }

  lines.push('---');
  lines.push(`*Exported from AI Triad Taxonomy Editor · ${new Date().toLocaleDateString()}*`);
  lines.push('');

  return lines.join('\n');
}

export function chatToText(entries: ChatExportEntry[], options: ChatExportOptions): string {
  const sep = '='.repeat(72);
  const lines = headerBlock(options, entries.length, sep);
  lines.push('');

  for (const entry of entries) {
    const label = speakerLabel(entry.speaker, topicOf(options)).toUpperCase();
    const time = formatDate(entry.timestamp);
    lines.push(`${label} (${time}):`);
    lines.push(entry.content);
    lines.push('');
  }

  lines.push(sep);
  lines.push(`Exported from AI Triad Taxonomy Editor · ${new Date().toLocaleDateString()}`);
  lines.push('');

  return lines.join('\n');
}

const PRINT_STYLES = `
  @page { margin: 1in; }
  body {
    /* A Unicode-safe stack, with ligatures off so copied text keeps its letters (t/2486: 'fi' and 'fl' ligature glyphs copy as unreadable characters). */
    font-family: 'Segoe UI', 'Noto Sans', 'DejaVu Sans', 'Helvetica Neue', Arial, 'Arial Unicode MS', sans-serif;
    font-variant-ligatures: none;
    font-size: 11pt;
    line-height: 1.6;
    color: #222;
    max-width: 100%;
  }
  h1 { font-size: 18pt; margin-top: 0; border-bottom: 2px solid #333; padding-bottom: 6px; }
  .chat-export-meta { color: #666; font-size: 10pt; margin-bottom: 16px; }
  .chat-entry { margin-bottom: 16px; }
  .chat-entry-speaker {
    font-size: 12pt;
    font-weight: bold;
    margin-top: 18px;
    margin-bottom: 4px;
    break-inside: avoid;
    break-after: avoid;
  }
  .chat-entry-time { font-weight: normal; color: #888; font-size: 10pt; margin-left: 8px; }
  .chat-entry-content { margin: 4px 0; }
  .chat-entry-content p { margin: 6px 0; }
  .chat-entry-content h1, .chat-entry-content h2, .chat-entry-content h3, .chat-entry-content h4 { font-size: 11.5pt; margin: 10px 0 4px; border: 0; padding: 0; break-after: avoid; }
  .chat-entry-content ul { padding-left: 20px; margin: 4px 0; }
  .chat-entry-content blockquote { margin: 6px 0; padding: 4px 10px; border-left: 3px solid #ccc; color: #555; }
  .chat-entry-content code { background: #f0f0f0; padding: 1px 4px; border-radius: 3px; font-family: Consolas, 'DejaVu Sans Mono', monospace; font-size: 0.9em; }
  .chat-entry-refs a { color: #2563eb; text-decoration: none; }
  .chat-entry-refs { break-inside: avoid; }
  .chat-entry-refs { font-size: 9pt; color: #888; margin-top: 4px; }
  .chat-entry-system .chat-entry-speaker { color: #6b7280; }
  .chat-entry-system .chat-entry-content { color: #6b7280; font-style: italic; }
  .chat-export-footer { margin-top: 24px; padding-top: 8px; border-top: 1px solid #ddd; font-size: 9pt; color: #888; }
`;

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The origin to link refs against, or undefined when none was given or it is not http(s). Credentials and a query or fragment are dropped. */
function linkOrigin(baseUrl: string | undefined): string | undefined {
  if (!baseUrl || !URL.canParse(baseUrl)) return undefined; // an unusable baseUrl means refs stay plain text
  const u = new URL(baseUrl);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

function refHtml(ref: TaxonomyRef, origin: string | undefined, nodeTitle: ChatExportOptions['nodeTitle'], ctx: TopicContext): string {
  const title = ref.label || nodeTitle?.(ref.node_id);
  const text = `${escapeHtml(ref.node_id)}${title ? ` "${escapeHtml(title)}"` : ''}`;
  const pov = ctx.campByPrefix(ref.node_id.split('-')[0])?.key; // the camp's own key; a prefix that is not a camp (cc, pol, sit) gets no link
  if (!origin || !pov) return text;
  return `<a href="${escapeHtml(`${origin}/taxonomy/${pov}/${encodeURIComponent(ref.node_id)}`)}">${text}</a>`;
}

export function chatToPrintHtml(entries: ChatExportEntry[], options: ChatExportOptions): string {
  const origin = linkOrigin(options.baseUrl);
  const entriesHtml = entries.map(entry => {
    const label = speakerLabel(entry.speaker, topicOf(options));
    const time = formatDate(entry.timestamp);
    const color = speakerColor(entry.speaker, topicOf(options));
    const isSystem = entry.speaker === 'system';

    let refsHtml = '';
    if (entry.taxonomy_refs.length > 0) {
      refsHtml = `<div class="chat-entry-refs">refs: ${entry.taxonomy_refs.map(r => refHtml(r, origin, options.nodeTitle, topicOf(options))).join(', ')}</div>`;
    }

    return `<div class="chat-entry${isSystem ? ' chat-entry-system' : ''}">
  <div class="chat-entry-speaker" style="color: ${color}">
    ${escapeHtml(label)}<span class="chat-entry-time">${escapeHtml(time)}</span>
  </div>
  <div class="chat-entry-content">${markdownToHtml(entry.content)}</div>
  ${refsHtml}
</div>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${escapeHtml(options.title || 'Chat Export')}</title>
<style>${PRINT_STYLES}</style>
</head>
<body>
<h1>${escapeHtml(options.title || 'Untitled Chat')}</h1>
<div class="chat-export-meta">
  Perspective: ${escapeHtml(povLabel(options))} · Mode: ${escapeHtml(MODE_LABELS[options.mode] ?? options.mode)}<br>
  Exported: ${new Date().toLocaleDateString()} · ${entries.length} ${entries.length === 1 ? 'message' : 'messages'}
</div>
${entriesHtml}
<div class="chat-export-footer">
  Exported from AI Triad Taxonomy Editor · ${new Date().toLocaleDateString()}
</div>
</body>
</html>`;
}

export function chatToJson(entries: ChatExportEntry[], options: ChatExportOptions): string {
  return JSON.stringify(
    {
      schema: 'ai-triad-chat-export/1',
      title: options.title,
      pov: options.pov,
      mode: options.mode,
      exportedAt: new Date().toISOString(),
      messages: entries,
    },
    null,
    2,
  );
}

export function chatExportFilename(title: string, ext: string): string {
  const slug = slugify(title);
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `chat-${slug}-${date}.${ext}`;
}
