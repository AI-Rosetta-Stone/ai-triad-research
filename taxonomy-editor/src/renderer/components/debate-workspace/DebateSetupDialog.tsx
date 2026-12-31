// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useEffect, useRef, useState, Fragment, type ReactNode } from 'react';
import { api } from '@bridge';
import { DEBATE_AUDIENCES } from '../../types/debate';
import { DebateSourceViewer } from '../debate/DebateSourceViewer';
import { useDebateStore } from '../../hooks/useDebateStore';
import { notClosedChip } from './DebateHeader';
import { NextRoundsSection } from './NextRoundsSection';
import { humanizeUrl } from './DebateHeader';
import { usePolicySourceName } from '../policy/usePolicySourceName';
import { useDialog } from '../shared/useDialog'; // t/4909
import './DebateSetupDialog.css';

type DWStore = ReturnType<typeof useDebateStore.getState>;
type ActiveDebateSession = NonNullable<DWStore['activeDebate']>;

function CopyButton({ text, label, onCopied }: { text: string; label?: string; onCopied?: () => void }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    <button
      className="btn btn-sm"
      onClick={() => {
        void api.clipboardWriteText(text);
        setCopied(true);
        onCopied?.();
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      }}
      aria-label={copied ? 'Copied' : (label ?? 'Copy')}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/** t/4906: this dialog is view-only (no edit controls), so read-only community readers get it
 *  too, named Details; own debates keep Setup. */
export function setupNamingFor(communityReadOnly: boolean, advancedView = true): { label: string; title: string } {
  // t/1195: Setup is the owner's name for it and shows in the Advanced view only; everyone else gets Details.
  return communityReadOnly || !advancedView ? { label: 'Details', title: 'Debate Details' } : { label: 'Setup', title: 'Debate Setup' };
}

/** t/1316 (Design t/1316#1/#2): the facts the header's status row and the community attribution line used to carry. */
function statusLabel(phase: string): string {
  return notClosedChip(phase) ?? 'Closed';
}

function communityMetaOf(d: ActiveDebateSession): { by?: string; on?: string } {
  const m = (d as unknown as { community_metadata?: { submitted_by_display?: string; submitted_at?: string } }).community_metadata;
  if (!m) return {};
  const on = m.submitted_at ? new Date(m.submitted_at) : null;
  return { by: m.submitted_by_display, on: on && !Number.isNaN(on.getTime()) ? on.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + on.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : undefined };
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Fragment>
      <dt className="dsd-setup-dt">{label}</dt>
      <dd className="dsd-setup-dd">{children}</dd>
    </Fragment>
  );
}

/** Status, access and sharing: what the header's status row and the community line said, now one click away (t/1316). */
function OverviewSection({ activeDebate, audienceLabel, createdStr, coverage }: {
  activeDebate: ActiveDebateSession; audienceLabel: string | null; createdStr: string; coverage?: ReactNode;
}) {
  const readOnly = useDebateStore(s => s.communityReadOnly);
  const meta = communityMetaOf(activeDebate);
  return (
    <section className="dsd-section">
      <div className="dsd-section-label">Overview</div>
      <dl className="dsd-setup-dl">
        <DetailRow label="Status">{statusLabel(activeDebate.phase)}</DetailRow>
        <DetailRow label="Debate date">{createdStr}</DetailRow>
        {audienceLabel && <DetailRow label="Audience">{audienceLabel}</DetailRow>}
        <DetailRow label="AI model">{activeDebate.debate_model || 'Not recorded'}</DetailRow>
        {readOnly && <DetailRow label="Access">Read-only</DetailRow>}
        {meta.by && <DetailRow label="Shared by">{meta.by}</DetailRow>}
        {meta.on && <DetailRow label="Shared on">{meta.on}</DetailRow>}
        {coverage && <DetailRow label="Coverage">{coverage}</DetailRow>}
      </dl>
    </section>
  );
}


/** t/1875: the parts of the topic that differ from the final text, as the Topic evolution rows. */
function topicWasChanged(topic: ActiveDebateSession['topic']): boolean {
  return (topic.original !== '' && topic.original !== topic.final) ||
    (topic.refined != null && topic.refined !== topic.final);
}

function scopeChipsOf(scope: ActiveDebateSession['topic']['scope']): string[] {
  if (!scope) return [];
  return [
    scope.domain || null,
    scope.risk_level ? `Risk: ${scope.risk_level}` : null,
    scope.time_horizon || null,
  ].filter((c): c is string => c != null);
}

function audienceLabelOf(audience: ActiveDebateSession['audience']): string | null {
  if (!audience) return null;
  return DEBATE_AUDIENCES.find(a => a.id === audience)?.label ?? audience;
}

function createdStrOf(createdAt: string): string {
  const created = new Date(createdAt);
  return (
    created.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
    ' · ' +
    created.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  );
}

function hasDistinctStageModelsOf(d: ActiveDebateSession): boolean {
  const stageModels = d.stage_models;
  return stageModels != null && Object.values(stageModels).some(v => v !== d.debate_model);
}

function TopicEvolution({ topic }: { topic: ActiveDebateSession['topic'] }) {
  return (
    <details style={{ marginTop: 10 }}>
      <summary className="dsd-summary">Topic evolution</summary>
      <dl style={{ margin: '8px 0 0', display: 'grid', gap: 4 }}>
        {topic.original !== topic.final && (
          <Fragment>
            <dt style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Original</dt>
            <dd style={{ margin: 0 }}>{topic.original}</dd>
          </Fragment>
        )}
        {topic.refined != null && topic.refined !== topic.final && (
          <Fragment>
            <dt style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Refined</dt>
            <dd style={{ margin: 0 }}>{topic.refined}</dd>
          </Fragment>
        )}
      </dl>
    </details>
  );
}

function TopicClauses({ clauses }: { clauses: string[] }) {
  return (
    <details style={{ marginTop: 10 }}>
      <summary className="dsd-summary">
        Clauses ({clauses.length})
      </summary>
      <ol style={{ margin: '8px 0 0', paddingLeft: 20 }}>
        {clauses.map((c, i) => (
          <li key={i} style={{ fontSize: '0.9rem', marginBottom: 4 }}>{c}</li>
        ))}
      </ol>
    </details>
  );
}

function ScopeChips({ chips }: { chips: string[] }) {
  return (
    <details style={{ marginTop: 10 }}>
      <summary className="dsd-summary">Scope</summary>
      <div className="dsd-scope-chips">
        {chips.map((chip, i) => (
          <span key={i} className="dsd-scope-chip">{chip}</span>
        ))}
      </div>
    </details>
  );
}

function TopicSection({ topic }: { topic: ActiveDebateSession['topic'] }) {
  const scopeChips = scopeChipsOf(topic.scope);
  return (
    <section className="dsd-section">
      <div className="dsd-section-label">Topic</div>
      <div className="dsd-topic-row">
        <p className="dsd-topic-text">{topic.final}</p>
        <CopyButton text={topic.final} label="Copy topic" />
      </div>
      {topicWasChanged(topic) && <TopicEvolution topic={topic} />}
      {topic.clauses && topic.clauses.length > 0 && <TopicClauses clauses={topic.clauses} />}
      {scopeChips.length > 0 && <ScopeChips chips={scopeChips} />}
    </section>
  );
}

function SourceRefRow({ sourceRef, srcIsUrl }: { sourceRef: string; srcIsUrl: boolean }) {
  const sourceName = usePolicySourceName(sourceRef);
  return (
    <>
      {srcIsUrl ? (
        <button
          className="dsd-source-url-btn"
          onClick={() => void api.openExternal(sourceRef)}
          aria-label={`Open source URL in browser: ${sourceRef}`}
        >
          {humanizeUrl(sourceRef)}
        </button>
      ) : (
        // t/3325: a resolved policy name is text; only an unresolved reference reads as code.
        sourceName !== sourceRef ? <span>{sourceName}</span> : <code style={{ fontSize: '0.85rem', wordBreak: 'break-all' }}>{sourceName}</code>
      )}
      {srcIsUrl && (
        <button
          className="btn btn-sm"
          onClick={() => void api.openExternal(sourceRef)}
          aria-label="Open source URL in browser"
        >
          Open
        </button>
      )}
      <CopyButton text={sourceRef} label="Copy source reference" />
    </>
  );
}

function SourceContent({ content, sourceRef, srcIsUrl }: { content: string; sourceRef: string; srcIsUrl: boolean }) {
  const [sourceEverOpened, setSourceEverOpened] = useState(false);
  return (
    <details
      style={{ marginTop: 10 }}
      onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open) setSourceEverOpened(true);
      }}
    >
      <summary className="dsd-summary">View source content</summary>
      {sourceEverOpened && (
        <div className="dsd-source-content-wrap">
          <DebateSourceViewer
            content={content}
            sourceType={srcIsUrl ? 'url' : 'document'}
            sourceRef={sourceRef}
          />
        </div>
      )}
    </details>
  );
}

function SourceSection({ activeDebate }: { activeDebate: ActiveDebateSession }) {
  const srcIsUrl = /^https?:\/\//i.test(activeDebate.source_ref);
  return (
    <section className="dsd-section">
      <div className="dsd-section-label">Source</div>
      <div className="dsd-source-row">
        <span className="dsd-source-badge">{activeDebate.source_type}</span>
        {activeDebate.source_ref !== '' && <SourceRefRow sourceRef={activeDebate.source_ref} srcIsUrl={srcIsUrl} />}
      </div>
      {activeDebate.source_content !== '' && (
        <SourceContent content={activeDebate.source_content} sourceRef={activeDebate.source_ref} srcIsUrl={srcIsUrl} />
      )}
    </section>
  );
}

function SetupRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Fragment>
      <dt className="dsd-setup-dt">{label}</dt>
      <dd className="dsd-setup-dd">{children}</dd>
    </Fragment>
  );
}

function OriginRow({ origin }: { origin: NonNullable<ActiveDebateSession['origin']> }) {
  return (
    <SetupRow label="Origin">
      {origin.mode}
      {origin.command && (
        <code style={{ marginLeft: 6, fontSize: '0.8rem', wordBreak: 'break-all' }}>
          {origin.command}
        </code>
      )}
    </SetupRow>
  );
}

function SetupRows({ d }: { d: ActiveDebateSession }) {
  return (
    <dl className="dsd-setup-dl">
      {d.evaluator_model && <SetupRow label="Evaluator">{d.evaluator_model}</SetupRow>}
      {d.protocol_id && (
        <SetupRow label="Protocol">
          {d.protocol_id}
          {d.moderator_mode ? ` · moderator: ${d.moderator_mode}` : ''}
        </SetupRow>
      )}
      {/* t/3936: a draft debate's calls run at a fixed temperature, so a saved one would be untrue. */}
      {d.debate_temperature !== undefined && !d.draft_test && (
        <SetupRow label="Temp">
          {d.debate_temperature}
          {d.model_tier ? ` · Tier ${d.model_tier}` : ''}
        </SetupRow>
      )}
      {d.origin && <OriginRow origin={d.origin} />}
      <SetupRow label="Well-tested nodes">{d.exclude_greatest_hits ? 'excluded' : 'included'}</SetupRow>
    </dl>
  );
}

function StageModels({ stageModels }: { stageModels: Record<string, string> }) {
  return (
    <details style={{ marginTop: 10 }}>
      <summary className="dsd-summary">Per-stage models</summary>
      <dl style={{ margin: '8px 0 0', display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 12px', fontSize: '0.85rem' }}>
        {Object.entries(stageModels).map(([k, v]) => (
          <Fragment key={k}>
            <dt style={{ color: 'var(--text-secondary)' }}>{k}</dt>
            <dd style={{ margin: 0 }}>{v}</dd>
          </Fragment>
        ))}
      </dl>
    </details>
  );
}

function SetupSection({ activeDebate }: { activeDebate: ActiveDebateSession }) {
  return (
    <section className="dsd-section">
      <div className="dsd-section-label">Setup</div>
      <SetupRows d={activeDebate} />
      {hasDistinctStageModelsOf(activeDebate) && <StageModels stageModels={activeDebate.stage_models!} />}
    </section>
  );
}

function IdentifiersSection({ activeDebate, onIdCopied }: { activeDebate: ActiveDebateSession; onIdCopied: () => void }) {
  return (
    <section>
      <div className="dsd-section-label">Identifiers</div>
      <dl className="dsd-id-dl">
        <dt className="dsd-id-dt">id</dt>
        <dd style={{ margin: 0 }}><code className="dsd-id-code">{activeDebate.id}</code></dd>
        <dd style={{ margin: 0 }}><CopyButton text={activeDebate.id} label="Copy debate id" onCopied={onIdCopied} /></dd>
        {activeDebate.run_id && (
          <Fragment>
            <dt className="dsd-id-dt">run_id</dt>
            <dd style={{ margin: 0 }}><code className="dsd-id-code">{activeDebate.run_id}</code></dd>
            <dd style={{ margin: 0 }}><CopyButton text={activeDebate.run_id} label="Copy run ID" /></dd>
          </Fragment>
        )}
      </dl>
    </section>
  );
}

export function DebateSetupDialog({
  activeDebate,
  onClose,
  title,
  coverage,
}: {
  activeDebate: ActiveDebateSession;
  onClose: () => void;
  title: string;
  /** The coverage badge (it was in the header's status row, which moved here, t/1316). */
  coverage?: ReactNode;
}) {
  const [liveMessage, setLiveMessage] = useState('');
  const closeRef = useRef<HTMLButtonElement>(null);
  // t/4909: initialFocusRef matches this dialog's pre-existing "focus the close button"
  // behavior. aria-labelledby/id below already pair correctly on a hardcoded id — no need for
  // the hook's generated titleId.
  const { dialogRef } = useDialog({ onCancel: onClose, initialFocusRef: closeRef });

  return (
    <div className="dialog-overlay" onClick={onClose} role="presentation">
      <div
        ref={dialogRef}
        className="dialog dsd-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dsd-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dsd-header">
          <h3 id="dsd-title" style={{ margin: 0 }}>{title}</h3>
          <button ref={closeRef} className="debate-inspect-close" onClick={onClose} aria-label="Close">
            &times;
          </button>
        </div>

        {/* TOPIC */}
        <TopicSection topic={activeDebate.topic} />

        <OverviewSection activeDebate={activeDebate} audienceLabel={audienceLabelOf(activeDebate.audience)} createdStr={createdStrOf(activeDebate.created_at)} coverage={coverage} />

        <NextRoundsSection />

        {/* SOURCE */}
        {activeDebate.source_type !== 'topic' && <SourceSection activeDebate={activeDebate} />}

        {/* BACKGROUND */}
        {activeDebate.topic.background && (
          <section className="dsd-section">
            <div className="dsd-section-label">Background</div>
            <p style={{ margin: 0, lineHeight: 1.6, fontSize: '0.9rem' }}>{activeDebate.topic.background}</p>
          </section>
        )}

        {/* SETUP */}
        <SetupSection activeDebate={activeDebate} />

        {/* IDENTIFIERS */}
        <IdentifiersSection activeDebate={activeDebate} onIdCopied={() => setLiveMessage('Debate id copied')} />

        <div className="dsd-live-region" aria-live="polite" aria-atomic="true">{liveMessage}</div>
      </div>
    </div>
  );
}
