// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2476 (PI; Design t/2476#2): a node's Related tab listed its Debate Refs and Conflicts as raw ids in chips that did nothing. Each is now a disclosure row: a chevron and the TITLE
// as link-like text; a click opens a short inline summary with one action (Open debate / Open conflict). One row is open per list. A reference that cannot be found reads
// `Debate not available · <short id>` (muted, not a button, the full id in the tooltip, one WARN per id); while the lists are still loading the row says `Loading debate…`.

import { useEffect, useId, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useCommunityStore } from '../../hooks/useCommunityStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useTopic } from '../../topic/TopicProvider';
import { goToPath } from '../../navigation/restore';
import './RelatedRefRows.css';

const shortId = (id: string): string => id.slice(0, 8);
const formatDate = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

/** One row's disclosure: the chevron + title button, and the summary region under it while open. */
function DisclosureRow({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  const regionId = useId();
  return (
    <div className="rrr-row">
      <button type="button" className="rrr-toggle" aria-expanded={open} aria-controls={open ? regionId : undefined} onClick={onToggle}>
        <span className="rrr-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className="rrr-title">{title}</span>
      </button>
      {open && <div id={regionId} role="region" aria-label={title} className="rrr-summary">{children}</div>}
    </div>
  );
}

/** A reference that cannot be shown: muted text, no button, the short id after it, the full id in the tooltip. */
function UnavailableRow({ kind, id }: { kind: 'Debate' | 'Conflict'; id: string }) {
  return (
    <div className="rrr-row rrr-unavailable" title={id}>
      {kind} not available · <span className="rrr-short-id">{shortId(id)}</span>
    </div>
  );
}

/** Warns once per missing id (the lookup has finished and the id is still unknown). */
function useWarnOnce(kind: string, ids: string[]): void {
  const warned = useRef<Set<string>>(new Set());
  const key = ids.join('|');
  useEffect(() => {
    for (const id of ids) {
      if (warned.current.has(id)) continue;
      warned.current.add(id);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'related-tab', level: 'warn', message: `${kind} reference ${id} was not found`, error: { name: 'UnknownReference', message: id } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the ids' identity
  }, [key, kind]);
}

/** In its own component so the topic is read only once a summary is open (the row list itself needs no topic). */
function OpenDebateButton({ path }: { path: string }) {
  const topic = useTopic();
  return <button type="button" className="rrr-action" onClick={() => goToPath(topic, path)}>Open debate</button>;
}

type Own = { title: string; created_at: string; topic_text?: string; turn_count?: number } | undefined;
type Pub = { title: string; created_at: string } | undefined;

/** What a found debate's summary shows: its title, the motion when it differs, and the short facts line. Own sessions carry more than community entries do. */
function debateSummary(id: string, own: Own, pub: Pub): { title: string; motion: string; facts: string } {
  const found = (own ?? pub) as NonNullable<Own | Pub>;
  const extra = (own ?? pub) as { camps?: unknown[]; turn_count?: number };
  const camps = extra.camps?.length;
  const turns = extra.turn_count;
  const facts = [formatDate(found.created_at), camps !== undefined ? `${camps} camps` : '', turns !== undefined ? `${turns} turns` : ''].filter(Boolean).join(' · ');
  return { title: found.title || shortId(id), motion: own?.topic_text ?? '', facts };
}

function FoundDebateRow({ id, own, pub, open, onToggle }: { id: string; own: Own; pub: Pub; open: boolean; onToggle: () => void }) {
  const { title, motion, facts } = debateSummary(id, own, pub);
  return (
    <DisclosureRow title={title} open={open} onToggle={onToggle}>
      {motion && motion !== title && <p className="rrr-line">{motion}</p>}
      {facts && <p className="rrr-line rrr-muted">{facts}</p>}
      {!own && pub && <p className="rrr-line rrr-muted">Community debate</p>}
      <OpenDebateButton path={`/debate/${id}${own ? '' : '?community=1'}`} />
    </DisclosureRow>
  );
}

export function DebateRefRows({ ids }: { ids: string[] }) {
  const sessions = useDebateStore(s => s.sessions);
  const sessionsLoading = useDebateStore(s => s.sessionsLoading);
  const loadSessions = useDebateStore(s => s.loadSessions);
  const community = useCommunityStore(s => s.debates);
  const communityLoading = useCommunityStore(s => s.loading);
  const fetchDebates = useCommunityStore(s => s.fetchDebates);
  const [openId, setOpenId] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);

  // The Related tab can be opened before either list has been loaded: ask for them once.
  useEffect(() => {
    if (asked) return;
    setAsked(true);
    if (sessions.length === 0 && !sessionsLoading) void loadSessions();
    if (community.length === 0 && !communityLoading) void fetchDebates();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
  }, []);

  const loading = !asked || sessionsLoading || communityLoading;
  const mine = new Map(sessions.map(s => [s.id, s]));
  const shared = new Map(community.map(d => [d.id, d]));
  useWarnOnce('Debate', loading ? [] : ids.filter(id => !mine.has(id) && !shared.has(id)));

  return (
    <div>
      {ids.map(id => {
        const own = mine.get(id);
        const pub = shared.get(id);
        const found = own ?? pub;
        if (!found) return loading ? <div key={id} className="rrr-row rrr-unavailable">Loading debate…</div> : <UnavailableRow key={id} kind="Debate" id={id} />;
        return <FoundDebateRow key={id} id={id} own={own} pub={pub} open={openId === id} onToggle={() => setOpenId(o => (o === id ? null : id))} />;
      })}
    </div>
  );
}

export function ConflictRefRows({ ids }: { ids: string[] }) {
  const conflicts = useTaxonomyStore(s => s.conflicts);
  const navigateToConflict = useTaxonomyStore(s => s.navigateToConflict);
  const [openId, setOpenId] = useState<string | null>(null);
  const loading = conflicts === null || conflicts === undefined;
  const byId = new Map((conflicts ?? []).map(c => [c.claim_id, c]));
  useWarnOnce('Conflict', loading ? [] : ids.filter(id => !byId.has(id)));

  return (
    <div>
      {ids.map(id => {
        const c = byId.get(id);
        if (!c) return loading ? <div key={id} className="rrr-row rrr-unavailable">Loading conflict…</div> : <UnavailableRow key={id} kind="Conflict" id={id} />;
        return (
          <DisclosureRow key={id} title={c.claim_label || shortId(id)} open={openId === id} onToggle={() => setOpenId(o => (o === id ? null : id))}>
            {c.description && <p className="rrr-line rrr-clamp">{c.description}</p>}
            <p className="rrr-line rrr-muted">{String(c.status).toLowerCase() === 'resolved' ? 'Resolved' : 'Open'}</p>
            <button type="button" className="rrr-action" onClick={() => navigateToConflict(id)}>Open conflict</button>
          </DisclosureRow>
        );
      })}
    </div>
  );
}
