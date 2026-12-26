// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4336 (t/4333): one row per real document (canonicalDocId), fetched per node through getNodeSources
// instead of the whole-corpus index. A per-node cache shows the last result at once and revalidates in the
// background; the server's indexVersion says whether the refetched data replaced it.

import { useState, useEffect, useMemo, useRef } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { SourceReference, SourceCardMeta } from '../../../../../lib/sourceIndex/types';
import { comparisonText, formatVerbatimDisplay } from '../../../../../lib/sourceIndex/verbatim'; // t/1226: the one shared Verbatim helper
import { groupByDocument, sortDocumentGroups, type DocumentGroup } from './sourceGrouping';
import { safeExternalUrl } from './SourceCard';
import { referenceLine } from './sourceRefText';
import { useTopic } from '../../topic/TopicProvider';
import { SourcesSortControl, useSourcesSortMode } from './SourcesSortControl';
import { getClientConfig } from '../../lib/clientConfig';
import { sourceGapsOf, panelNoteOf, type DocGaps } from './sourceGaps';
import './SourcesPanel.css';

export type { SourceReference } from '../../../../../lib/sourceIndex/types';

export interface NodeSources {
  sources: SourceReference[];
  cards: Record<string, SourceCardMeta>;
  indexVersion: number;
}

// Per-node cache: node id -> the last data the server returned for it (and its indexVersion).
const _nodeCache = new Map<string, NodeSources>();

/** Test seam: empty the per-node cache. */
export function __resetSourcesCacheForTests(): void { _nodeCache.clear(); }

// t/1226: a verbatim may be an array of spans; the key compares the spans joined by the shared rule, never a comma-join.
const REF_KEY = (r: SourceReference) => `${r.point}\u0000${comparisonText(r.verbatim)}`;
const group = (d: NodeSources) => groupByDocument(d.sources, { refKey: REF_KEY, component: 'sources-panel' });

/**
 * t/4336 step 0: time from opening a node's Sources tab to having its data, so the t/4333 change has a
 * like-for-like before/after taken from the same mark on hosted prod. `cache` is `hit` when this node's data
 * was already cached (shown at once, then revalidated); `rows` is the real-document row count.
 */
function recordFirstRender(nodeId: string, ms: number, cache: 'hit' | 'miss', d: NodeSources): void {
  getGlobalRecorder()?.record({
    type: 'lifecycle', component: 'sources-panel', level: 'info',
    message: 'sources-panel.first-render',
    data: { nodeId, ms: Math.round(ms), cache, refs: d.sources.length, rows: group(d).length },
  });
}

function recordFetchError(nodeId: string, err: unknown, keptCached: boolean): void {
  const e = err as Error;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'sources-panel', level: 'error',
    message: `Failed to load sources for ${nodeId}`,
    error: { name: e?.name ?? 'Error', message: String(err), stack: e?.stack },
  });
  if (keptCached) {
    getGlobalRecorder()?.record({
      type: 'state.change', component: 'sources-panel', level: 'warn',
      message: 'sources fetch failed; showing the cached sources for this node (may be stale)',
      data: { nodeId },
    });
  }
}

/** Load a node's sources: the cached copy at once if there is one, then the server's (replacing it if newer). */
function useNodeSources(nodeId: string, preloaded?: NodeSources): { data: NodeSources | null; error: string | null; loadedFor: string | null; retry: () => void } {
  const [data, setData] = useState<NodeSources | null>(() => preloaded ?? _nodeCache.get(nodeId) ?? null);
  const [error, setError] = useState<string | null>(null);
  // t/4919 fix (TL review on #4648, p/356#162): the node id `data`/`error` actually belong to.
  // Right after `nodeId` changes, this hook's state still reflects the PREVIOUS node for one
  // render (this effect hasn't fired yet) — a caller defaulting an "open the first X" state off
  // `data` alone defaults against stale, previous-node data. Gate on `loadedFor === nodeId`.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  // t/1202: bumping this re-runs the fetch below (the 'Try again' button on a failed load).
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // t/1377: a caller that already holds this node's getNodeSources response passes it, and the panel makes no call of its own.
    if (preloaded) {
      setData(preloaded);
      setError(null);
      setLoadedFor(nodeId);
      return;
    }
    let cancelled = false;
    const startedAt = performance.now();
    const cached = _nodeCache.get(nodeId);
    setData(cached ?? null);
    setError(null);
    setLoadedFor(nodeId); // data (cached-or-null) now legitimately reflects this node
    if (cached) recordFirstRender(nodeId, performance.now() - startedAt, 'hit', cached);

    api.getNodeSources(nodeId).then((fresh) => {
      if (cancelled) return;
      if (cached && cached.indexVersion === fresh.indexVersion) return; // unchanged: keep what's on screen
      _nodeCache.set(nodeId, fresh);
      setData(fresh);
      if (!cached) recordFirstRender(nodeId, performance.now() - startedAt, 'miss', fresh);
    }, (err: unknown) => {
      if (cancelled) return;
      recordFetchError(nodeId, err, !!cached);
      if (!cached) setError('Could not load the sources for this node.');
    });
    return () => { cancelled = true; };
  }, [nodeId, attempt, preloaded]);

  return { data, error, loadedFor, retry: () => setAttempt((n) => n + 1) };
}

/** The URL without its scheme, cut at 60 characters with an ellipsis only when it was cut. */
export function shortUrl(href: string): string {
  const bare = href.replace(/^https?:\/\//, '');
  return bare.length > 60 ? `${bare.slice(0, 60)}...` : bare;
}

function ReferenceItem({ reference: ref, pilot }: { reference: SourceReference; pilot: boolean }) {
  const quote = formatVerbatimDisplay(ref.verbatim);
  const topic = useTopic();
  const line = referenceLine(ref, key => topic.campByKey(key)?.label);
  const hasPoint = !pilot || !!ref.point?.trim(); // t/2775: a topic whose index has no point line draws no empty `What the document says` row
  return (
    <div className="sources-panel-ref">
      {line && <div className="sources-panel-ref-line">{line}</div>}
      {hasPoint && (
        <>
          <div className="sources-panel-ref-label">What the document says (AI summary)</div>
          <div className="sources-panel-ref-point">{ref.point}</div>
        </>
      )}
      {quote && (
        <>
          <div className="sources-panel-ref-label">Quoted from the document</div>
          <blockquote className="sources-panel-ref-verbatim">{quote}</blockquote>
        </>
      )}
    </div>
  );
}

function DocumentBody({ id, g, card, pilot, gaps, bare }: { id: string; g: DocumentGroup<SourceReference>; card: SourceCardMeta | undefined; pilot: boolean; gaps: DocGaps; bare: boolean }) {
  const { first, refs } = g;
  // The card's link, or without a card the reference's own URL (http/https only).
  const href = safeExternalUrl(card ? card.url : first.url);
  const tags = (card?.topicTags ?? []).filter(t => t.trim());
  return (
    <div className="sources-panel-doc-body" id={id}>
      {card?.oneLiner && <p className="sources-panel-doc-summary">{card.oneLiner}</p>}
      {tags.length > 0 && (
        <div className="sources-panel-doc-tags">{tags.map(t => <span key={t} className="sources-panel-doc-tag">{t}</span>)}</div>
      )}
      {href && (
        <a
          className="sources-panel-doc-url"
          href={href}
          onClick={(e) => { e.preventDefault(); void api.openExternal(href); }}
          title={href}
        >
          {shortUrl(href)}
        </a>
      )}
      {pilot && !bare && gaps.link && <p className="sources-panel-note">No link recorded</p>}
      {refs.map((ref, i) => <ReferenceItem key={i} reference={ref} pilot={pilot} />)}
    </div>
  );
}

/** `A. Author, 2025-06-01`: the authors (the card's) and the date (the card's, else the reference's), either part left out when absent. */
function bylineOf(g: DocumentGroup<SourceReference>, card: SourceCardMeta | undefined): string {
  const authors = (card?.authors ?? []).filter(a => a.trim());
  return [authors.join(', '), card?.datePublished || g.first.datePublished].filter(Boolean).join(', ');
}

/** The byline, with the note that the authors are not recorded (t/2775) in front of it on a row that lacks them while other rows have them. */
function DocumentByline({ byline, authorsNote }: { byline: string; authorsNote: boolean }) {
  if (!byline && !authorsNote) return null;
  return (
    <span className="sources-panel-doc-byline">
      {authorsNote && <span className="sources-panel-muted">Authors not recorded</span>}{authorsNote && byline && ', '}{byline}
    </span>
  );
}

/** A row's title, its byline and, where the topic says what its index lacks (t/2775), the notes for the fields this row does not have. A document known only by its id shows the id in mono. */
function DocumentTitleBlock({ g, card, sayGaps, gaps }: { g: DocumentGroup<SourceReference>; card: SourceCardMeta | undefined; sayGaps: boolean; gaps: DocGaps }) {
  const titleText = card?.title || g.first.title;
  return (
    <>
      <span className={titleText ? 'sources-panel-doc-title' : 'sources-panel-doc-title sources-panel-doc-id'}>{titleText || g.canonicalDocId}</span>
      {sayGaps && gaps.title && <span className="sources-panel-note">Title not recorded</span>}
      <DocumentByline byline={bylineOf(g, card)} authorsNote={sayGaps && gaps.authors} />
    </>
  );
}

function DocumentRow({ group: g, card, expanded, onToggle, pilot, gaps, bare }: {
  group: DocumentGroup<SourceReference>;
  card: SourceCardMeta | undefined;
  expanded: boolean;
  onToggle: () => void;
  pilot: boolean;
  gaps: DocGaps;
  bare: boolean;
}) {
  const bodyId = `sources-doc-${g.canonicalDocId}`;
  return (
    <div className="sources-panel-doc">
      <button
        className={`sources-panel-doc-header${expanded ? ' sources-panel-doc-expanded' : ''}`}
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={bodyId}
      >
        <span className="sources-panel-doc-caret" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        <span className="sources-panel-doc-main">
          <DocumentTitleBlock g={g} card={card} sayGaps={pilot && !bare} gaps={gaps} />
          <span className="sources-panel-doc-count">{g.refs.length} reference{g.refs.length !== 1 ? 's' : ''}</span>
        </span>
      </button>
      {expanded && <DocumentBody id={bodyId} g={g} card={card} pilot={pilot} gaps={gaps} bare={bare} />}
    </div>
  );
}

interface SourcesPanelProps {
  nodeId: string;
  /** t/1377: this node's getNodeSources response, when the caller already has it (the sources drawer): the panel then makes no fetch. */
  sources?: NodeSources;
  /** The caller prints the document and reference counts itself (the sources drawer). */
  hideSummary?: boolean;
}

/** The sort control earns its place only past this many documents (Design t/1365#1). */
const SORT_MIN_DOCUMENTS = 4;

export function SourcesPanel({ nodeId, sources, hideSummary }: SourcesPanelProps) {
  const { data, error, loadedFor, retry } = useNodeSources(nodeId, sources);
  const [expanded, setExpanded] = useState<string | null>(null);
  // t/4919: track which node's first group we've already defaulted open, so a background
  // revalidation (new `data` identity, same node) doesn't reopen a group the user collapsed.
  const defaultAppliedFor = useRef<string | null>(null);

  useEffect(() => { setExpanded(null); defaultAppliedFor.current = null; }, [nodeId]);

  const [sortMode, setSortMode] = useSourcesSortMode();
  // t/4389: rows ordered by the displayed title (the source card's title when there is one), or by count.
  const groups = useMemo(
    () => (data ? sortDocumentGroups(group(data), sortMode, g => data.cards[g.canonicalDocId]?.title || g.first.title || g.canonicalDocId) : []),
    [data, sortMode],
  );
  // t/2775 (docs/ux/pilot-topic-reading-only.md section 3b): under a topic that is not the default one the fields its source index lacks are said, not left blank.
  const pilot = getClientConfig().topic?.isDefault === false;
  const gapsByDoc = useMemo(() => groups.map(g => sourceGapsOf(g, data?.cards[g.canonicalDocId])), [groups, data]);
  const panelNote = pilot ? panelNoteOf(groups, gapsByDoc) : null;

  // t/4919: default the first group open, once per node, only after the data has loaded.
  // `loadedFor === nodeId` guards against the stale render right after a node switch, where
  // `groups` (and this effect's own closure) can still reflect the PREVIOUS node (fix, p/356#162).
  useEffect(() => {
    if (loadedFor === nodeId && groups.length > 0 && defaultAppliedFor.current !== nodeId) {
      setExpanded(groups[0].canonicalDocId);
      defaultAppliedFor.current = nodeId;
    }
  }, [loadedFor, groups, nodeId]);

  if (error) {
    return (
      <div className="sources-panel-error" role="alert">
        {error}{' '}
        <button type="button" className="sources-panel-retry" onClick={retry}>Try again</button>
      </div>
    );
  }
  if (!data) return <div className="sources-panel-loading">Loading source references...</div>;
  if (groups.length === 0) return <div className="sources-panel-empty">No sources reference this node.</div>;

  const refCount = groups.reduce((n, g) => n + g.refs.length, 0);
  return (
    <div className="sources-panel">
      {(!hideSummary || groups.length >= SORT_MIN_DOCUMENTS) && (
        <div className="sources-summary-row">
          {!hideSummary && (
            <div className="sources-panel-summary">
              {refCount} reference{refCount !== 1 ? 's' : ''} across {groups.length} document{groups.length !== 1 ? 's' : ''}
            </div>
          )}
          {groups.length >= SORT_MIN_DOCUMENTS && <SourcesSortControl mode={sortMode} onChange={setSortMode} />}
        </div>
      )}
      {panelNote && <p className="sources-panel-note sources-panel-topnote">{panelNote.text}</p>}
      {groups.map((g, i) => (
        <DocumentRow
          key={g.canonicalDocId}
          group={g}
          card={data.cards[g.canonicalDocId]}
          expanded={expanded === g.canonicalDocId}
          onToggle={() => setExpanded(expanded === g.canonicalDocId ? null : g.canonicalDocId)}
          pilot={pilot}
          gaps={gapsByDoc[i]}
          bare={panelNote?.bare ?? false}
        />
      ))}
    </div>
  );
}
