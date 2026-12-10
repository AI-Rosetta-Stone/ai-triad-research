// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1857 (Design docs/ux/debate-generated-title.md, Debate Engine p/255#96): the debate heading's generated title, description and AI-drafted chip, and the
// Source line's host. Pure. Everything here is untrusted text (a model wrote it from a document or a URL): the header renders it as plain text nodes, never
// as markdown or HTML.

import { getGlobalRecorder } from '@lib/flight-recorder/index';

/** The fields Debate Engine adds to `session.topic` (all optional: an older debate has none). */
export interface TopicTitleFields {
  title?: unknown;
  description?: unknown;
  title_provenance?: unknown;
  title_model?: unknown;
  final?: unknown;
}

export interface GeneratedHeading {
  title: string;
  /** Plain text, 2 to 4 sentences; null when absent or empty (no empty paragraph). */
  description: string | null;
  /** True only for 'ai-drafted': human-edited and anything else show no chip. */
  aiDrafted: boolean;
  /** The chip's title attribute (Design §3.2). */
  chipTitle: string | null;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * The generated heading, or null for today's heading: no title (an older debate, or the fields not yet arrived) or provenance 'fallback' (the engine could not
 * generate; the heading stays topic.final, with no description, no chip and no Source line).
 */
export function generatedHeading(topic: TopicTitleFields | null | undefined): GeneratedHeading | null {
  const title = text(topic?.title);
  if (!title || topic?.title_provenance === 'fallback') return null;
  const aiDrafted = topic?.title_provenance === 'ai-drafted';
  const model = text(topic?.title_model);
  return {
    title,
    description: text(topic?.description) || null,
    aiDrafted,
    chipTitle: aiDrafted ? (model ? `Title and description drafted by ${model}; not yet reviewed` : 'Title and description drafted by an AI; not yet reviewed') : null,
  };
}

/** The Source line: the hostname without `www.` and the full URL, for an http or https `topic.final` only; null for a typed question or any other scheme. */
export function sourceLink(topicFinal: unknown): { host: string; url: string } | null {
  const raw = text(topicFinal);
  if (!/^https?:\/\//i.test(raw)) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.replace(/^www\./i, '');
    return host ? { host, url: u.href } : null;
  } catch (err) {
    // A typed question that merely starts with 'http': expected, so a warn, and no Source line.
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateHeading', level: 'warn', message: 'topic.final looks like a URL but does not parse; no Source line', error: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack } });
    return null;
  }
}
