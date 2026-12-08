// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Vocabulary term annotation — detects disambiguated colloquial terms in debate
// text and wraps them with styled React elements showing canonical form tooltips.
//
// Pattern mirrors lineageMatcher.ts: process React children from react-markdown,
// replace text node matches with annotated spans.

import React from 'react';
import { injectLineageLinks } from './lineageMatcher';

/** t/1605: what a caller's renderMark receives for one matched vocabulary term. */
export interface VocabMark { key: string; text: string; colloquial: string; canonical?: string; confidence: string }

export interface VocabResolution {
  colloquial: string;
  canonical: string;
  confidence: string;
  offset?: number;
}

/**
 * Build a matcher for vocabulary terms from resolution data.
 * Groups by colloquial term (deduplicates — same term always resolves to same canonical per speaker).
 */
function buildVocabMatcher(resolutions: VocabResolution[]): {
  regex: RegExp;
  lookup: Map<string, { colloquial: string; canonical: string; confidence: string }>;
} | null {
  if (resolutions.length === 0) return null;

  // Deduplicate by colloquial term (all occurrences resolve the same way per speaker)
  const lookup = new Map<string, { colloquial: string; canonical: string; confidence: string }>();
  for (const r of resolutions) {
    const key = r.colloquial.toLowerCase();
    if (!lookup.has(key)) {
      lookup.set(key, { colloquial: r.colloquial, canonical: r.canonical, confidence: r.confidence });
    }
  }

  // Build regex — sort longest-first to prevent partial matches
  const terms = [...lookup.keys()].sort((a, b) => b.length - a.length);
  const pattern = terms.map(t => `\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).join('|');
  return { regex: new RegExp(pattern, 'gi'), lookup };
}

// Elements whose children should NOT be processed
const SKIP_ELEMENTS = new Set(['code', 'pre', 'a', 'script', 'style']);

/** One matched vocabulary term as a node: the caller's renderMark when given (t/1605), else the pale anchor. */
function vocabMarkNode({ key, matchedText, info, onVocabClick, renderMark }: {
  key: string;
  matchedText: string;
  info: { colloquial: string; canonical: string; confidence: string } | undefined;
  onVocabClick?: () => void;
  renderMark?: (m: VocabMark) => React.ReactNode;
}): React.ReactNode {
  const confidence = info?.confidence ?? 'medium';
  const colloquial = info?.colloquial ?? matchedText;
  if (renderMark) return renderMark({ key, text: matchedText, colloquial, canonical: info?.canonical, confidence });
  return React.createElement('a', {
    key,
    className: `vocab-term vocab-confidence-${confidence}`,
    href: '#',
    'data-vocab-colloquial': colloquial,
    'data-vocab-canonical': info?.canonical,
    onClick: (e: React.MouseEvent) => {
      e.preventDefault();
      onVocabClick?.();
    },
  }, matchedText);
}

function linkifyVocabText(
  text: string,
  matcher: { regex: RegExp; lookup: Map<string, { colloquial: string; canonical: string; confidence: string }> },
  keyPrefix: string,
  onVocabClick?: () => void,
  renderMark?: (m: VocabMark) => React.ReactNode,
): React.ReactNode {
  const { regex, lookup } = matcher;
  regex.lastIndex = 0;

  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let matchCount = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const matchedText = match[0];
    const info = lookup.get(matchedText.toLowerCase());

    parts.push(vocabMarkNode({ key: `${keyPrefix}-v${matchCount++}`, matchedText, info, onVocabClick, renderMark }));
    lastIndex = regex.lastIndex;
  }

  if (parts.length === 0) return text;
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return React.createElement(React.Fragment, null, ...parts);
}

/**
 * Recursively process React children, replacing text nodes with vocabulary-annotated versions.
 */
function injectVocabLinks(
  children: React.ReactNode,
  matcher: { regex: RegExp; lookup: Map<string, { colloquial: string; canonical: string; confidence: string }> },
  keyPrefix = 'vb',
  onVocabClick?: () => void,
  renderMark?: (m: VocabMark) => React.ReactNode,
): React.ReactNode {
  return React.Children.map(children, (child, i) => {
    if (typeof child === 'string') {
      return linkifyVocabText(child, matcher, `${keyPrefix}-${i}`, onVocabClick, renderMark);
    }
    if (typeof child === 'number') {
      return linkifyVocabText(String(child), matcher, `${keyPrefix}-${i}`, onVocabClick, renderMark);
    }
    if (!React.isValidElement(child)) return child;

    const elementType = typeof child.type === 'string' ? child.type : '';
    if (SKIP_ELEMENTS.has(elementType)) return child;

    const props = child.props as Record<string, unknown>;
    // t/1605: a glossary mark wins over a vocabulary mark on the same words (and a button never nests in a button).
    if (typeof props.className === 'string' && props.className.includes('glossary-match')) return child;
    if (props.children != null) {
      return React.cloneElement(
        child,
        {},
        injectVocabLinks(props.children as React.ReactNode, matcher, `${keyPrefix}-${i}`, onVocabClick, renderMark),
      );
    }
    return child;
  });
}

/**
 * Create react-markdown `components` overrides that inject both vocabulary
 * annotations and lineage links. Vocabulary runs first (inner), lineage second (outer).
 *
 * Returns the static lineageMarkdownComponents if no vocab resolutions provided.
 */
export function getDebateMarkdownComponents(
  vocabResolutions: VocabResolution[] | null | undefined,
  onVocabClick?: () => void,
  onLineageClick?: () => void,
  renderMark?: (m: VocabMark) => React.ReactNode,
): Record<string, React.ComponentType<{ children?: React.ReactNode; node?: unknown }>> {
  const matcher = vocabResolutions && vocabResolutions.length > 0
    ? buildVocabMatcher(vocabResolutions)
    : null;

  if (!matcher) {
    const injectLg = (children: React.ReactNode) => injectLineageLinks(children, 'lg', onLineageClick);
    return {
      p: ({ children, node: _, ...props }) => React.createElement('p', props, injectLg(children)),
      li: ({ children, node: _, ...props }) => React.createElement('li', props, injectLg(children)),
      td: ({ children, node: _, ...props }) => React.createElement('td', props, injectLg(children)),
      blockquote: ({ children, node: _, ...props }) => React.createElement('blockquote', props, injectLg(children)),
    };
  }

  // Chain: vocab first, then lineage
  const inject = (children: React.ReactNode) => injectLineageLinks(injectVocabLinks(children, matcher, 'vb', onVocabClick, renderMark), 'lg', onLineageClick);

  return {
    p: ({ children, node: _, ...props }) => React.createElement('p', props, inject(children)),
    li: ({ children, node: _, ...props }) => React.createElement('li', props, inject(children)),
    td: ({ children, node: _, ...props }) => React.createElement('td', props, inject(children)),
    blockquote: ({ children, node: _, ...props }) => React.createElement('blockquote', props, inject(children)),
  };
}
