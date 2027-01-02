// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3991 (Design t/3989): one step of a draft test, in the normal debate card's look, with Statement, Why and How.
// Prompts and answers are shown as plain text: a draft can hold anything, so nothing here is read as HTML or Markdown.

import { useState, type ReactNode } from 'react';
import { draftCallPrompt, type DraftCallLog } from '@lib/debate/draftTest/callLog';
import type { StoredDraftCall } from '@lib/debate/types/diagnostics';
import type { TranscriptEntry } from '@lib/debate/types';
import { CampGlyph } from '../shared/CampGlyph';
import { StatementTierPills } from './StatementTierPills';
import { BdiGroundingView } from './TaxonomyRefs';
import { modeOfTier, type DisplayMode } from './utils';
import type { CallGroup } from './draftStepsModel';
import './StatementCard.css';

export const OLD_TEST = 'This test ran before prompts were saved, so the exact prompt and answer can’t be shown.';

const seconds = (ms: number): string => (ms < 1000 ? 'under a second' : `${Math.round(ms / 1000)} ${Math.round(ms / 1000) === 1 ? 'second' : 'seconds'}`);

/** The exact words of one try. */
function Exact({ log, call, n }: { log: DraftCallLog; call: StoredDraftCall; n: number }) {
  return (
    <>
      <h5 className="ds-label">Prompt, try {n} (exact, in full)</h5>
      <pre className="ds-exact">{draftCallPrompt(log, call)}</pre>
      <h5 className="ds-label">Answer, try {n} (exact, in full)</h5>
      {call.answer === undefined ? <p className="ds-note">No answer came back.</p> : <pre className="ds-exact">{call.answer}</pre>}
    </>
  );
}

/** A try before the last one: why it was not used, and its words on request. */
function Earlier({ log, call, n, partly }: { log: DraftCallLog; call: StoredDraftCall; n: number; partly: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="ds-note">
        <strong>Try {n}{call.unused ? ` was not ${partly ? 'fully ' : ''}used:` : ''}</strong> {call.unused}
        {call.unused ? '. ' : ' '}
        <button type="button" className="dp-link" aria-expanded={open} onClick={() => setOpen(v => !v)}>
          {open ? 'Hide' : 'Show'} its prompt and answer
        </button>
      </div>
      {open && <Exact log={log} call={call} n={n} />}
    </>
  );
}

function Tries({ log, group, who, company, partly }: { log: DraftCallLog; group: CallGroup; who?: string; company: (model: string) => string; partly: boolean }) {
  const { calls } = group;
  const last = calls[calls.length - 1];
  const total = calls.reduce((sum, c) => sum + c.ms, 0);
  return (
    <div className="ds-tries">
      {who && <h4 className="ds-who">{who}</h4>}
      <p className="ds-model">Model: {last.model} ({company(last.model)}) · {calls.length} {calls.length === 1 ? 'try' : 'tries'} · {seconds(total)}</p>
      {calls.slice(0, -1).map((call, i) => <Earlier key={i} log={log} call={call} n={i + 1} partly={partly} />)}
      {last.unused && <div className="ds-note"><strong>Try {calls.length} was not {partly ? 'fully ' : ''}used:</strong> {last.unused}.</div>}
      <Exact log={log} call={last} n={calls.length} />
    </div>
  );
}

export interface DraftStepCardProps {
  id: string;
  /** Who or what this step is, and when: "Skeptic", "Opening". */
  name: string;
  kind?: string;
  /** A reader's camp; absent on the app's own steps, which are grey. */
  camp?: string;
  tier: string;
  onTier: (tier: string) => void;
  /** The Statement view. */
  children: ReactNode;
  /** The turn's entry, for Why. Absent = this step has no Why. */
  why?: TranscriptEntry;
  log: DraftCallLog;
  groups: CallGroup[];
  label: (camp: string) => string;
  company: (model: string) => string;
  /** The app's steps can use part of an answer; a reader's turn is used or not. */
  partly?: boolean;
}

const countOf = (entry: TranscriptEntry | undefined): number => (entry ? entry.taxonomy_refs.length + (entry.policy_refs?.length ?? 0) : 0);

const TIER_OF: Record<DisplayMode, string> = { text: 'detailed', why: 'why', analysis: 'reasoning' };

function How({ log, groups, label, company, partly }: Pick<DraftStepCardProps, 'log' | 'groups' | 'label' | 'company'> & { partly: boolean }) {
  if (groups.length === 0) return <p className="ds-note">{OLD_TEST}</p>;
  return groups.map(group => (
    <Tries key={group.camp ?? ''} log={log} group={group} who={groups.length > 1 && group.camp ? label(group.camp) : undefined} company={company} partly={partly} />
  ));
}

function Why({ entry }: { entry: TranscriptEntry }) {
  return (
    <div className="debate-statement-content">
      <BdiGroundingView refs={entry.taxonomy_refs} policyRefs={entry.policy_refs} collapsibleGroups emptyText="This answer cited none of the reader’s ideas." />
    </div>
  );
}

export function DraftStepCard({ id, name, kind, camp, tier, onTier, children, why, log, groups, label, company, partly = false }: DraftStepCardProps) {
  const modes: DisplayMode[] = why ? ['text', 'why', 'analysis'] : ['text', 'analysis'];
  const chosen = modeOfTier(tier);
  // "Every step: Why" reaches the app's steps too, which have none: they stay on Statement.
  const mode = modes.includes(chosen) ? chosen : 'text';
  const colour = camp ? `debate-speaker-${camp}` : 'ds-app';
  return (
    <article className={`ds-card debate-statement debate-redesign debate-type-statement ${colour}`} aria-label={[name, kind].filter(Boolean).join(', ')}>
      <div className="debate-statement-header">
        {camp && <CampGlyph camp={camp} size={16} />}
        <span className="debate-statement-speaker">{name}</span>
        {kind && <span className="debate-statement-kind">{kind}</span>}
        <StatementTierPills entry={{ id }} activeTier={TIER_OF[mode]} modes={modes} setEntryDisplayTier={(_, next) => onTier(next ?? 'detailed')} whySourceCount={countOf(why)} />
      </div>
      <div className="debate-statement-body">
        {mode === 'text' && children}
        {mode === 'why' && why && <Why entry={why} />}
        {mode === 'analysis' && <How log={log} groups={groups} label={label} company={company} partly={partly} />}
      </div>
    </article>
  );
}
