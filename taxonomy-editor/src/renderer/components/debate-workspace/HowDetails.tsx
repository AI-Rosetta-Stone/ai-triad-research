// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: the How (details) view. One item at a time, mounted only while it is open (the Diagnostics Components are lazy, t/1829; the theory page's text is
// part of this lazy chunk). Theory and Mechanisms renders docs/debate-how-theory-and-mechanisms.md; a Diagnostics item renders its registry Component with a
// link to that item's explanation on the theory page.

import { Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { SectionErrorBoundary } from './SectionErrorBoundary';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import theoryMd from '../../../../../docs/debate-how-theory-and-mechanisms.md?raw';
import type { DebateSession } from '@lib/debate/types';
import { getDiagnosticsSection } from '../debate-diagnostics/diagnosticsRegistry';
import type { DiagnosticsSectionId } from '../debate-diagnostics/diagnosticsRegistry';
import { scrollWithin } from '../../utils/scrollWithin';
import { classifyTheoryLink, splitTheoryDoc, theoryChunkDomId } from './howTheoryDoc';
import { THEORY_ID, THEORY_LABEL } from './howModel';
import './HowDetails.css';

interface Props {
  debate: DebateSession;
  /** 'theory' or a Diagnostics section id (already resolved against the list). */
  item: string;
  /** A heading of the theory page to scroll to (the 'How the X works' link). */
  at: string | null;
  /** Open an item (and, for the theory page, a heading). */
  onOpen: (item: string, at?: string) => void;
  onSelectEntry: (entryId: string) => void;
}

function Markdown({ text, onJump }: { text: string; onJump: (id: string) => void }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href = '', children }) => {
          const link = classifyTheoryLink(href);
          if (link.kind === 'blocked') return <>{children}</>; // only https and mailto links are live
          if (link.kind === 'page') return <button type="button" className="how-link" onClick={() => onJump(link.id)}>{children}</button>;
          return <a href={link.href} className="how-link" target="_blank" rel="noopener noreferrer">{children}</a>;
        },
      }}
    >{text}</ReactMarkdown>
  );
}

function TheoryPage({ at, onOpen }: { at: string | null; onOpen: Props['onOpen'] }) {
  const doc = useMemo(() => splitTheoryDoc(theoryMd), []);
  // A jump to the heading already shown only scrolls again: no second history entry, and the effect below does not re-run for an unchanged `at`.
  const onJump = (id: string) => {
    if (id === at) { const el = document.getElementById(theoryChunkDomId(id)); if (el) scrollWithin(el, { block: 'start' }); return; }
    onOpen(THEORY_ID, id);
  };
  useEffect(() => {
    if (!at) return;
    const el = document.getElementById(theoryChunkDomId(at));
    if (el) scrollWithin(el, { block: 'start' });
  }, [at]);
  return (
    <article className="how-page" aria-label={THEORY_LABEL}>
      <Markdown text={doc.intro} onJump={onJump} />
      {doc.chunks.map(c => <section key={c.id} id={theoryChunkDomId(c.id)} className="how-chunk"><Markdown text={c.markdown} onJump={onJump} /></section>)}
    </article>
  );
}

/** A section whose chunk fails to load shows an error line with Retry (a remount), not a crash. */
function SectionBoundary({ label, children }: { label: string; children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  return <SectionErrorBoundary key={attempt} section={label} onRetry={() => setAttempt(a => a + 1)}>{children}</SectionErrorBoundary>;
}

function DiagnosticsItem({ debate, id, onOpen, onSelectEntry }: { debate: DebateSession; id: DiagnosticsSectionId; onOpen: Props['onOpen']; onSelectEntry: Props['onSelectEntry'] }) {
  const def = getDiagnosticsSection(id);
  const Body = def.Component;
  return (
    <article className="how-item" aria-label={def.label}>
      <h2 className="how-item-title">{def.label}</h2>
      <SectionBoundary label={def.label}>
        <Suspense fallback={<p className="how-loading" role="status">Loading {def.label}…</p>}>
          <Body debate={debate} host="workspace" onSelectEntry={onSelectEntry} />
        </Suspense>
      </SectionBoundary>
      <p className="how-explain"><button type="button" className="how-link" onClick={() => onOpen(THEORY_ID, id)}>{`How the ${def.label} works ›`}</button></p>
    </article>
  );
}

export default function HowDetails({ debate, item, at, onOpen, onSelectEntry }: Props) {
  return (
    <section className="how-details" aria-label="How (details)">
      {item === THEORY_ID
        ? <TheoryPage at={at} onOpen={onOpen} />
        : <DiagnosticsItem debate={debate} id={item as DiagnosticsSectionId} onOpen={onOpen} onSelectEntry={onSelectEntry} />}
    </section>
  );
}
