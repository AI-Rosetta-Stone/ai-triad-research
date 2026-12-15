// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useEffect, useRef, useMemo, useState, useCallback } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useStore } from '../store/useStore';
import { buildSearchRegex, type SearchMode } from '../utils/searchRegex';
import { cosineSimilarity } from '../utils/similarity';
import PdfViewer from './PdfViewer';

/** The snapshot split around the highlighted quote. */
interface RenderedContent { before: string; match: string; after: string }

/**
 * Walks the original text from (origPos, normPos) until normPos reaches `targetNorm`, counting a whitespace run as the one space the
 * collapsed text has for it (t/2201: the two mapping loops of renderedContent, unchanged; t/2269 records how it treats a lone space).
 */
function advanceOriginal(snapshotText: string, origPos: number, normPos: number, targetNorm: number): [number, number] {
  while (normPos < targetNorm && origPos < snapshotText.length) {
    if (/\s/.test(snapshotText[origPos])) {
      origPos++;
      if (origPos < snapshotText.length && /\s/.test(snapshotText[origPos])) {
        while (origPos < snapshotText.length && /\s/.test(snapshotText[origPos])) {
          origPos++;
        }
        origPos--;
      }
    }
    origPos++;
    normPos++;
  }
  return [origPos, normPos];
}

/** `snapshotText` split at [start, end). */
function splitAt(snapshotText: string, start: number, end: number): RenderedContent {
  return {
    before: snapshotText.slice(0, start),
    match: snapshotText.slice(start, end),
    after: snapshotText.slice(end),
  };
}

/** The quote found only once whitespace is collapsed, mapped back to the original text; null when even that fails (t/2201). */
function normalizedMatch(snapshotText: string, verbatim: string): RenderedContent | null {
  const normalizedSnapshot = snapshotText.replace(/\s+/g, ' ');
  const normalizedVerbatim = verbatim.replace(/\s+/g, ' ');
  const normalizedIdx = normalizedSnapshot.indexOf(normalizedVerbatim);

  if (normalizedIdx !== -1) {
    // Map back to original positions by counting characters
    const [origPos, normPos] = advanceOriginal(snapshotText, 0, 0, normalizedIdx);
    let endNormPos = normalizedIdx + normalizedVerbatim.length;
    const [endOrigPos] = advanceOriginal(snapshotText, origPos, normPos, endNormPos);
    return splitAt(snapshotText, origPos, endOrigPos);
  }
  return null;
}

/** Find the verbatim quote in the snapshot: exact, then with whitespace collapsed, then by its first 80 characters (t/2201). */
function locateVerbatim(snapshotText: string, verbatim: string | undefined): RenderedContent | null {
  if (!snapshotText) return null;
  if (!verbatim) return { before: snapshotText, match: '', after: '' };

  // Try exact match first
  let matchIdx = snapshotText.indexOf(verbatim);

  // Try with normalized whitespace if exact match fails
  if (matchIdx === -1) {
    const normalized = normalizedMatch(snapshotText, verbatim);
    if (normalized) return normalized;

    // Try substring match (first 80 chars of verbatim)
    const snippet = verbatim.slice(0, 80);
    matchIdx = snapshotText.indexOf(snippet);
    if (matchIdx !== -1) {
      return splitAt(snapshotText, matchIdx, matchIdx + verbatim.length);
    }

    return { before: snapshotText, match: '', after: '' };
  }

  return splitAt(snapshotText, matchIdx, matchIdx + verbatim.length);
}

/** The selected document's snapshot text and source, and whether it is a PDF (t/2201). */
function selectedDocument<T extends { id: string; sourceType?: string }>(selectedKeyPoint: { docId: string } | null, snapshots: Record<string, string>, sources: T[]) {
  const snapshotText = selectedKeyPoint ? snapshots[selectedKeyPoint.docId] || '' : '';
  const source = selectedKeyPoint ? sources.find(s => s.id === selectedKeyPoint.docId) : null;
  const isPdfSource = source?.sourceType === 'pdf';
  return { snapshotText, source, isPdfSource };
}

export default function DocumentPane() {
  const selectedKeyPoint = useStore(s => s.selectedKeyPoint);
  const summaries = useStore(s => s.summaries);
  const snapshots = useStore(s => s.snapshots);
  const sources = useStore(s => s.sources);
  const documentSearchText = useStore(s => s.documentSearchText);
  const contentRef = useRef<HTMLDivElement>(null);

  // ── Search state ──────────────────────────────────────────────────
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMode, setSearchMode] = useState<SearchMode>('raw');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matchCount, setMatchCount] = useState(0);
  const [currentMatch, setCurrentMatch] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // ── Similar search state ──────────────────────────────────────────
  const [similarLoading, setSimilarLoading] = useState(false);
  const [similarSections, setSimilarSections] = useState<Array<{
    index: number; text: string; score: number; el: HTMLElement;
  }>>([]);

  // ── PDF mode state (Phase 1, t/2291) ──────────────────────────────
  const [pdfData, setPdfData] = useState<ArrayBuffer | null>(null);

  const keyPointData = useMemo(() => {
    if (!selectedKeyPoint) return null;
    const summary = summaries[selectedKeyPoint.docId];
    if (!summary?.pov_summaries?.[selectedKeyPoint.pov]) return null;
    const kp = summary.pov_summaries[selectedKeyPoint.pov].key_points[selectedKeyPoint.index];
    return kp || null;
  }, [selectedKeyPoint, summaries]);

  const { snapshotText, source, isPdfSource } = selectedDocument(selectedKeyPoint, snapshots, sources);

  // ── Fetch raw PDF bytes for pdf-type sources; null → Markdown fallback ──
  // (no raw PDF on disk, fetch error, or non-pdf type all leave pdfData null).
  useEffect(() => {
    if (!selectedKeyPoint || !isPdfSource) {
      setPdfData(null);
      return;
    }
    let cancelled = false;
    setPdfData(null);
    window.electronAPI.getPdfBytes(selectedKeyPoint.docId)
      .then(bytes => { if (!cancelled) setPdfData(bytes); })
      .catch(err => {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'document-pane',
          level: 'error',
          message: 'getPdfBytes failed',
          error: { name: (err as Error).name ?? 'Error', message: String(err) },
        });
        if (!cancelled) setPdfData(null);
      });
    return () => { cancelled = true; };
  }, [selectedKeyPoint, isPdfSource]);

  // Find and highlight the verbatim quote in the snapshot
  const renderedContent = useMemo(() => locateVerbatim(snapshotText, keyPointData?.verbatim), [snapshotText, keyPointData]);

  // Scroll to highlighted match
  useEffect(() => {
    if (!renderedContent?.match) return;
    const timer = setTimeout(() => {
      const mark = contentRef.current?.querySelector('.highlight-match');
      if (mark) {
        mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [renderedContent, selectedKeyPoint]);

  // ── Search: clear when document changes, or auto-populate from claim/concept click
  const prevDocRef = useRef(selectedKeyPoint?.docId);
  useEffect(() => {
    const docChanged = selectedKeyPoint?.docId !== prevDocRef.current;
    prevDocRef.current = selectedKeyPoint?.docId;

    if (documentSearchText) {
      setSearchQuery(documentSearchText);
      setSearchOpen(true);
      setCurrentMatch(0);
      // Auto-search from claims should use raw mode
      setSearchMode('raw');
    } else if (docChanged) {
      setSearchQuery('');
      setMatchCount(0);
      setCurrentMatch(0);
      setSimilarSections([]);
    }
  }, [selectedKeyPoint, documentSearchText]);

  // ── Search helpers ───────────────────────────────────────────────
  /** Count how many times `query` appears (case-insensitive) in the container text nodes */
  const countTextMatches = useCallback((container: HTMLElement, query: string): number => {
    const q = query.toLowerCase();
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let count = 0;
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null)) {
      const lower = (node.textContent || '').toLowerCase();
      let start = 0;
      while (true) {
        const idx = lower.indexOf(q, start);
        if (idx === -1) break;
        count++;
        start = idx + q.length;
      }
    }
    return count;
  }, []);

  /**
   * For auto-search (claims/concepts), find the best phrase that actually
   * appears in the document. Tries the full text first, then progressively
   * shorter word windows, then individual distinctive words.
   */
  const resolveSearchQuery = useCallback((fullText: string, container: HTMLElement): string => {
    const q = fullText.trim();
    if (countTextMatches(container, q) > 0) return q;

    const words = q.split(/\s+/);
    for (let windowSize = Math.min(4, words.length - 1); windowSize >= 2; windowSize--) {
      for (let i = 0; i <= words.length - windowSize; i++) {
        const phrase = words.slice(i, i + windowSize).join(' ');
        if (countTextMatches(container, phrase) > 0) return phrase;
      }
    }

    const stopWords = new Set(['which', 'their', 'there', 'would', 'could', 'should', 'about', 'these', 'those', 'being', 'between', 'through', 'during', 'before', 'after', 'other', 'because', 'while', 'where', 'since']);
    const distinctive = words
      .filter(w => w.length >= 6 && !stopWords.has(w.toLowerCase().replace(/[^a-z]/g, '')))
      .sort((a, b) => b.length - a.length);
    for (const word of distinctive) {
      if (countTextMatches(container, word) > 0) return word;
    }

    return q;
  }, [countTextMatches]);

  // ── Regex-based highlight (for raw / wildcard / regex modes) ─────
  const highlightWithRegex = useCallback((container: HTMLElement, regex: RegExp): number => {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null)) {
      textNodes.push(node);
    }

    let total = 0;
    for (const textNode of textNodes) {
      const text = textNode.textContent || '';
      regex.lastIndex = 0;
      const indices: Array<{ start: number; end: number }> = [];
      let m: RegExpExecArray | null;
      while ((m = regex.exec(text)) !== null) {
        if (m[0].length === 0) { regex.lastIndex++; continue; }
        indices.push({ start: m.index, end: m.index + m[0].length });
        if (indices.length > 500) break;
      }
      if (indices.length === 0) continue;

      const frag = document.createDocumentFragment();
      let lastEnd = 0;
      for (const { start, end } of indices) {
        if (start > lastEnd) {
          frag.appendChild(document.createTextNode(text.slice(lastEnd, start)));
        }
        const mark = document.createElement('mark');
        mark.className = 'search-highlight';
        mark.dataset.matchIndex = String(total);
        mark.textContent = text.slice(start, end);
        frag.appendChild(mark);
        total++;
        lastEnd = end;
      }
      if (lastEnd < text.length) {
        frag.appendChild(document.createTextNode(text.slice(lastEnd)));
      }
      textNode.parentNode?.replaceChild(frag, textNode);
    }

    return total;
  }, []);

  // ── Clear all highlights ─────────────────────────────────────────
  const clearHighlights = useCallback((container: HTMLElement) => {
    container.querySelectorAll('.search-highlight, .similar-highlight').forEach(el => {
      const parent = el.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(el.textContent || ''), el);
        parent.normalize();
      }
    });
  }, []);

  // ── Similar search: embedding-based ──────────────────────────────
  const runSimilarSearch = useCallback(async (query: string, container: HTMLElement) => {
    if (!query || query.length < 3) {
      setMatchCount(0);
      setSimilarSections([]);
      return;
    }

    setSimilarLoading(true);
    clearHighlights(container);

    try {
      // Collect paragraph-level text nodes from the rendered document
      const paragraphs: Array<{ text: string; el: HTMLElement }> = [];
      const blockEls = container.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote');
      blockEls.forEach(el => {
        const text = (el.textContent || '').trim();
        if (text.length >= 20) {
          paragraphs.push({ text, el: el as HTMLElement });
        }
      });

      if (paragraphs.length === 0) {
        setMatchCount(0);
        setSimilarSections([]);
        setSimilarLoading(false);
        return;
      }

      // Compute embeddings: query + all paragraphs
      const allTexts = [query, ...paragraphs.map(p => p.text)];
      const vectors = await window.electronAPI.computeEmbeddings(allTexts);
      const queryVec = vectors[0];

      // Score each paragraph
      const scored = paragraphs.map((p, i) => ({
        index: i,
        text: p.text,
        score: cosineSimilarity(queryVec, vectors[i + 1]),
        el: p.el,
      }));

      // Keep top matches above threshold
      const threshold = 0.5;
      const matches = scored
        .filter(s => s.score >= threshold)
        .sort((a, b) => b.score - a.score)
        .slice(0, 20);

      setSimilarSections(matches);
      setMatchCount(matches.length);
      setCurrentMatch(0);

      // Highlight matched paragraphs
      for (let i = 0; i < matches.length; i++) {
        const el = matches[i].el;
        el.classList.add('similar-highlight');
        el.dataset.matchIndex = String(i);
        el.dataset.similarScore = matches[i].score.toFixed(2);
      }

      // Scroll to best match
      if (matches.length > 0) {
        matches[0].el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'document-pane',
        level: 'error',
        message: 'Similar search failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      console.error('[DocumentPane] Similar search failed:', err);
      setMatchCount(0);
      setSimilarSections([]);
    } finally {
      setSimilarLoading(false);
    }
  }, [clearHighlights]);

  // ── Search: DOM-based highlighting ────────────────────────────────
  const highlightMatches = useCallback(() => {
    const container = contentRef.current;
    if (!container) return;

    clearHighlights(container);
    setSimilarSections([]);

    if (!searchQuery || searchQuery.length < 2) {
      setMatchCount(0);
      setCurrentMatch(0);
      return;
    }

    if (searchMode === 'similar') {
      runSimilarSearch(searchQuery, container);
      return;
    }

    // For auto-search from claims/concepts, find the best matching phrase
    let effectiveQuery = searchQuery;
    if (documentSearchText && searchQuery === documentSearchText && searchMode === 'raw') {
      effectiveQuery = resolveSearchQuery(searchQuery, container);
      if (effectiveQuery !== searchQuery) {
        setSearchQuery(effectiveQuery);
        return; // will re-run with updated query
      }
    }

    const regex = buildSearchRegex(effectiveQuery, searchMode, caseSensitive);
    if (!regex) {
      setMatchCount(0);
      setCurrentMatch(0);
      return;
    }

    const total = highlightWithRegex(container, regex);

    setMatchCount(total);
    if (total > 0) {
      setCurrentMatch(prev => (prev >= total ? 0 : prev));
    } else {
      setCurrentMatch(0);
    }
  }, [searchQuery, searchMode, caseSensitive, documentSearchText, resolveSearchQuery, clearHighlights, highlightWithRegex, runSimilarSearch]);

  useEffect(() => {
    // Small delay so ReactMarkdown finishes rendering
    const timer = setTimeout(highlightMatches, 50);
    return () => clearTimeout(timer);
  }, [highlightMatches, renderedContent]);

  // ── Search: scroll to current match ───────────────────────────────
  useEffect(() => {
    const container = contentRef.current;
    if (!container || matchCount === 0) return;

    if (searchMode === 'similar') {
      // For similar mode, scroll to the current similar section
      container.querySelectorAll('.similar-highlight').forEach(el => {
        el.classList.remove('similar-highlight--active');
      });
      const active = container.querySelector(
        `.similar-highlight[data-match-index="${currentMatch}"]`
      );
      if (active) {
        active.classList.add('similar-highlight--active');
        active.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } else {
      container.querySelectorAll('.search-highlight').forEach(el => {
        el.classList.remove('search-highlight--active');
      });
      const active = container.querySelector(
        `.search-highlight[data-match-index="${currentMatch}"]`
      );
      if (active) {
        active.classList.add('search-highlight--active');
        active.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [currentMatch, matchCount, searchMode]);

  // ── Search: navigation helpers ────────────────────────────────────
  const goNextMatch = useCallback(() => {
    if (matchCount === 0) return;
    setCurrentMatch(prev => (prev + 1) % matchCount);
  }, [matchCount]);

  const goPrevMatch = useCallback(() => {
    if (matchCount === 0) return;
    setCurrentMatch(prev => (prev - 1 + matchCount) % matchCount);
  }, [matchCount]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
    setMatchCount(0);
    setCurrentMatch(0);
    setSimilarSections([]);
    const container = contentRef.current;
    if (container) {
      clearHighlights(container);
    }
  }, [clearHighlights]);

  // ── Context menu ───────────────────────────────────────────────────
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; text: string } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    const selection = window.getSelection();
    const text = selection?.toString() || '';
    if (!text) return; // only show menu when text is selected
    e.preventDefault();
    setCtxMenu({ x: e.clientX, y: e.clientY, text });
  }, []);

  const handleCopyFromMenu = useCallback(() => {
    if (ctxMenu?.text) {
      (window as any).electronAPI.clipboardWriteText(ctxMenu.text);
    }
    setCtxMenu(null);
  }, [ctxMenu]);

  // Close context menu on click outside or Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const handleClick = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [ctxMenu]);

  // ── Keyboard shortcuts ────────────────────────────────────────────
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 0);
      }
      if (e.key === 'Escape' && searchOpen) {
        closeSearch();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [searchOpen, closeSearch]);

  if (!selectedKeyPoint) {
    return <DocumentEmptyState />;
  }

  // PDF mode — render the real PDF viewer instead of the Markdown shadow.
  // Falls through to the Markdown render below when pdfData is null (no raw
  // PDF, still loading, or fetch failed). PdfViewer owns its own Find/Similar
  // search + verbatim highlight over the pdf.js text layer (t/2292); the
  // excerpt banner is kept for context alongside the in-document highlight.
  if (isPdfSource && pdfData) {
    return <PdfDocumentView title={source?.title || selectedKeyPoint.docId} keyPointData={keyPointData} pdfData={pdfData} />;
  }

  const matchStatusText = () => {
    if (searchMode === 'similar') {
      if (similarLoading) return 'Searching...';
      if (matchCount > 0) return `${currentMatch + 1} / ${matchCount}`;
      if (searchQuery.length >= 3) return 'No matches';
      return '';
    }
    if (searchQuery.length < 2) return '';
    return matchCount > 0 ? `${currentMatch + 1} / ${matchCount}` : 'No matches';
  };

  return (
    <>
      <div className="pane-header">
        <h2>{source?.title || selectedKeyPoint.docId}</h2>
        <DocumentSearchControls
          searchOpen={searchOpen} setSearchOpen={setSearchOpen} searchInputRef={searchInputRef}
          searchMode={searchMode} setSearchMode={setSearchMode} searchQuery={searchQuery} setSearchQuery={setSearchQuery}
          caseSensitive={caseSensitive} setCaseSensitive={setCaseSensitive} matchCount={matchCount} setCurrentMatch={setCurrentMatch}
          matchStatusText={matchStatusText} goPrevMatch={goPrevMatch} goNextMatch={goNextMatch} closeSearch={closeSearch}
        />
      </div>

      <ExcerptBanner keyPointData={keyPointData} renderedContent={renderedContent} />

      <div
        className="pane-body document-body"
        ref={contentRef}
        onContextMenu={handleContextMenu}
      >
        <SnapshotView snapshotText={snapshotText} renderedContent={renderedContent} />

        <DocContextMenu ctxMenu={ctxMenu} ctxMenuRef={ctxMenuRef} handleCopyFromMenu={handleCopyFromMenu} />
      </div>

      <SimilarResultsBar searchMode={searchMode} similarSections={similarSections} currentMatch={currentMatch} setCurrentMatch={setCurrentMatch} />
    </>
  );
}

// ── DocumentPane's render, by part (t/2201: moved out unchanged, no hooks) ──

/** The excerpt fields the pane shows for the selected key point. */
interface ExcerptData { excerpt_context: string; verbatim?: string }

function DocumentEmptyState() {
  return (
    <>
      <div className="pane-header">
        <h2>Document</h2>
      </div>
      <div className="pane-body">
        <div className="empty-state">
          Click a key point, claim, or concept to view its source document
        </div>
      </div>
    </>
  );
}

function PdfDocumentView({ title, keyPointData, pdfData }: { title: string; keyPointData: ExcerptData | null; pdfData: ArrayBuffer }) {
  return (
    <>
      <div className="pane-header">
        <h2>{title}</h2>
      </div>
      {keyPointData && (
        <div className="excerpt-banner">
          <div className="excerpt-banner-label">Excerpt Context</div>
          <div className="excerpt-banner-context">{keyPointData.excerpt_context}</div>
          {keyPointData.verbatim && (
            <div className="excerpt-banner-quote">
              &ldquo;{keyPointData.verbatim}&rdquo;
            </div>
          )}
        </div>
      )}
      <PdfViewer data={pdfData} verbatim={keyPointData?.verbatim} />
    </>
  );
}

interface SearchControlsProps {
  searchOpen: boolean;
  setSearchOpen: (open: boolean) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  searchMode: SearchMode;
  setSearchMode: (mode: SearchMode) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  caseSensitive: boolean;
  setCaseSensitive: (update: (v: boolean) => boolean) => void;
  matchCount: number;
  setCurrentMatch: (index: number) => void;
  matchStatusText: () => string;
  goPrevMatch: () => void;
  goNextMatch: () => void;
  closeSearch: () => void;
}

function DocumentSearchControls({
  searchOpen, setSearchOpen, searchInputRef, searchMode, setSearchMode, searchQuery, setSearchQuery, caseSensitive, setCaseSensitive,
  matchCount, setCurrentMatch, matchStatusText, goPrevMatch, goNextMatch, closeSearch,
}: SearchControlsProps) {
  return (
        <div className="doc-search-controls">
          {searchOpen ? (
            <div className="doc-search-bar">
              <input
                ref={searchInputRef}
                type="text"
                className="doc-search-input"
                placeholder={searchMode === 'similar' ? 'Semantic search...' : 'Find in document...'}
                value={searchQuery}
                onChange={e => { setSearchQuery(e.target.value); setCurrentMatch(0); }}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.shiftKey ? goPrevMatch() : goNextMatch();
                  }
                  if (e.key === 'Escape') {
                    closeSearch();
                  }
                }}
              />
              <select
                className="doc-search-mode"
                value={searchMode}
                onChange={e => { setSearchMode(e.target.value as SearchMode); setCurrentMatch(0); }}
                title="Search mode"
              >
                <option value="raw">Raw</option>
                <option value="wildcard">Wildcard</option>
                <option value="regex">Regex</option>
                <option value="similar">Similar</option>
              </select>
              {searchMode !== 'similar' && (
                <button
                  className={`doc-search-case${caseSensitive ? ' active' : ''}`}
                  onClick={() => setCaseSensitive(v => !v)}
                  title="Case sensitive"
                >
                  Aa
                </button>
              )}
              <span className="doc-search-count">
                {matchStatusText()}
              </span>
              <button className="doc-search-nav" onClick={goPrevMatch} disabled={matchCount === 0} title="Previous (Shift+Enter)">&#x25B2;</button>
              <button className="doc-search-nav" onClick={goNextMatch} disabled={matchCount === 0} title="Next (Enter)">&#x25BC;</button>
              <button className="doc-search-close" onClick={closeSearch} title="Close (Esc)">&times;</button>
            </div>
          ) : (
            <button
              className="doc-search-toggle"
              onClick={() => { setSearchOpen(true); setTimeout(() => searchInputRef.current?.focus(), 0); }}
              title="Find in document (Ctrl+F)"
            >
              &#x1F50D;
            </button>
          )}
        </div>
  );
}

function ExcerptBanner({ keyPointData, renderedContent }: { keyPointData: ExcerptData | null; renderedContent: RenderedContent | null }) {
  return (
    <>
      {keyPointData && (
        <div className="excerpt-banner">
          <div className="excerpt-banner-label">Excerpt Context</div>
          <div className="excerpt-banner-context">{keyPointData.excerpt_context}</div>
          {keyPointData.verbatim && !renderedContent?.match && (
            <div className="excerpt-banner-quote">
              &ldquo;{keyPointData.verbatim}&rdquo;
            </div>
          )}
        </div>
      )}
    </>
  );
}

function SnapshotView({ snapshotText, renderedContent }: { snapshotText: string; renderedContent: RenderedContent | null }) {
  return (
    <>
        {!snapshotText && (
          <div className="empty-state">No snapshot available for this source</div>
        )}

        {renderedContent && (
          <div className="snapshot-text">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{renderedContent.before}</ReactMarkdown>
            {renderedContent.match && (
              <mark className="highlight-match">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{renderedContent.match}</ReactMarkdown>
              </mark>
            )}
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{renderedContent.after}</ReactMarkdown>
          </div>
        )}
    </>
  );
}

function DocContextMenu({ ctxMenu, ctxMenuRef, handleCopyFromMenu }: {
  ctxMenu: { x: number; y: number; text: string } | null;
  ctxMenuRef: React.RefObject<HTMLDivElement | null>;
  handleCopyFromMenu: () => void;
}) {
  return (
    <>
        {ctxMenu && (
          <div
            ref={ctxMenuRef}
            className="doc-context-menu"
            style={{ top: ctxMenu.y, left: ctxMenu.x }}
          >
            <button className="doc-context-menu-item" onClick={handleCopyFromMenu}>
              Copy
            </button>
          </div>
        )}
    </>
  );
}

function SimilarResultsBar({ searchMode, similarSections, currentMatch, setCurrentMatch }: {
  searchMode: SearchMode;
  similarSections: Array<{ index: number; text: string; score: number; el: HTMLElement }>;
  currentMatch: number;
  setCurrentMatch: (index: number) => void;
}) {
  return (
    <>
      {searchMode === 'similar' && similarSections.length > 0 && (
        <div className="similar-results-bar">
          {similarSections.map((s, i) => (
            <button
              key={i}
              className={`similar-result-chip${i === currentMatch ? ' active' : ''}`}
              onClick={() => setCurrentMatch(i)}
              title={s.text.slice(0, 80)}
            >
              {(s.score * 100).toFixed(0)}%
            </button>
          ))}
        </div>
      )}
    </>
  );
}
