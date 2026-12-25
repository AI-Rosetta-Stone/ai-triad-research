// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3193 step 1 (docs/ux/new-topic-flow.md 3.4, mock 03): the issue, its id and scope, and the budget. 'Check wording' is the one paid call;
// the person chooses the wording and approves. Approving saves through Set-TopicIssue; the screen writes no file itself.

import { useState } from 'react';
import { api } from '@bridge';
import type { SetupScope } from '@lib/topic/setupSchema';
import { useSavedRead } from './useSavedRead';
import type { SetupFlow, StageId } from '@lib/topic/setupSchema';
import type { TopicStepResult } from '../../../shared/topicSetupContract';
import { SetupFrame } from './SetupFrame';
import { StepStatusPanel } from './StepStatusPanel';
import { useTopicStep } from './useTopicStep';

const DEFAULT_BUDGET = 5;
const CHECKS = [
  ['single_issue', 'One issue, not a field'],
  ['two_sided', 'Reasonable people could disagree'],
  ['neutral_wording', 'Wording does not lean one way'],
  ['clear_scope', 'Scope is clear'],
] as const;

interface IssueCheck {
  checks?: Record<string, { pass: boolean; reason: string } | undefined>;
  rewrites?: { sentence: string; why: string }[];
  topicId?: string;
  domainPhrase?: string;
  coreProposition?: string;
  tensions?: string[];
}

/** The last suggestion the command stored, so a step resumed (or run in PowerShell) shows it without another call. */
const stored = (flow: SetupFlow | null): IssueCheck | undefined =>
  (flow?.stages['1']?.draft as { suggested?: { result?: IssueCheck } } | undefined)?.suggested?.result;

const lines = (text: string): string[] => text.split('\n').map(l => l.trim()).filter(Boolean);

function WordingCard({ check, onUse }: { check: IssueCheck; onUse: (sentence: string) => void }) {
  return (
    <section className="topic-card" aria-label="Wording check">
      <ul className="topic-checks">
        {CHECKS.map(([id, name]) => {
          const verdict = check.checks?.[id];
          return verdict && (
            <li key={id}><span aria-hidden="true">{verdict.pass ? '✓' : '⚠'}</span> <strong>{name}{verdict.pass ? '' : ' (warning)'}:</strong> {verdict.reason}</li>
          );
        })}
      </ul>
      {(check.rewrites ?? []).map(r => (
        <div className="topic-rewrite" key={r.sentence}>
          <p>{r.sentence}</p>
          <p className="topic-status-note">{r.why}</p>
          <button type="button" className="btn" onClick={() => onUse(r.sentence)}>Use this</button>
        </div>
      ))}
    </section>
  );
}

interface IssueForm {
  issue: string; name: string; phrase: string; scopeIn: string; scopeOut: string; budget: string;
}

/** What the fields start with: what was saved, else what the last wording check suggested. */
function initialForm(flow: SetupFlow | null): IssueForm {
  const pending = flow?.pending;
  const suggested = stored(flow);
  return {
    issue: pending?.issue ?? '',
    name: pending?.topicId ?? suggested?.topicId ?? '',
    phrase: pending?.domainPhrase ?? suggested?.domainPhrase ?? '',
    scopeIn: '', scopeOut: '',
    budget: String(flow?.budgetUsd ?? DEFAULT_BUDGET),
  };
}

const issueParams = (f: IssueForm) => ({ Issue: f.issue.trim(), ScopeIn: lines(f.scopeIn), ScopeOut: lines(f.scopeOut) });

function approveParams(f: IssueForm, suggestion: IssueCheck | undefined, saved: SetupScope | null) {
  const coreProposition = suggestion?.coreProposition ?? saved?.coreProposition;
  const tensions = suggestion?.tensions ?? saved?.tensions;
  return {
    ...issueParams(f), TopicId: f.name.trim(), DomainPhrase: f.phrase.trim(), BudgetUsd: Number(f.budget),
    ...(coreProposition ? { CoreProposition: coreProposition } : {}),
    ...(tensions?.length ? { Tension: tensions } : {}),
  };
}

const isReady = (f: IssueForm) => [f.issue, f.name, f.phrase].every(v => v.trim() !== '') && lines(f.scopeIn).length > 0 && Number(f.budget) > 0;

function IssueFields({ form, set, idFixed }: { form: IssueForm; set: (patch: Partial<IssueForm>) => void; idFixed: boolean }) {
  return (
    <>
      <label className="topic-field">Short id <span className="topic-status-note">{idFixed ? 'fixed' : 'fixed once you approve'}</span>
        <input value={form.name} maxLength={64} disabled={idFixed} onChange={e => set({ name: e.target.value })} />
      </label>
      <details className="topic-field">
        <summary>More</summary>
        <label className="topic-field">Domain phrase
          <input value={form.phrase} maxLength={200} onChange={e => set({ phrase: e.target.value })} />
          <span className="topic-status-note">The words the debaters use for this subject.</span>
        </label>
      </details>
      <label className="topic-field">In scope <span className="topic-status-note">one per line</span>
        <textarea rows={3} value={form.scopeIn} onChange={e => set({ scopeIn: e.target.value })} />
      </label>
      <label className="topic-field">Out of scope <span className="topic-status-note">one per line</span>
        <textarea rows={3} value={form.scopeOut} onChange={e => set({ scopeOut: e.target.value })} />
      </label>
      <label className="topic-field">Stop and ask me at $
        <input type="number" min={1} step={1} value={form.budget} onChange={e => set({ budget: e.target.value })} />
      </label>
    </>
  );
}

export function FrameStep({ flow, onOpenStep, onLeave, onSaved, onOpenSettings }: {
  flow: SetupFlow | null;
  onOpenStep: (stage: StageId) => void;
  onLeave: () => void;
  /** Re-reads flow.json after a command changed it. */
  onSaved: (approved: boolean) => void;
  onOpenSettings: () => void;
}) {
  const approved = flow?.stages['1']?.state === 'approved';
  const [form, setForm] = useState(() => initialForm(flow));
  const set = (patch: Partial<IssueForm>) => setForm(f => ({ ...f, ...patch }));
  const [confirming, setConfirming] = useState(false);
  const [scope, setScope] = useState<SetupScope | null>(null);
  const saved = useSavedRead(() => api.readTopicSetupScope(), ({ scope: found }) => {
    setScope(found);
    setForm(f => ({ ...f, scopeIn: f.scopeIn || found.in.join('\n'), scopeOut: f.scopeOut || found.out.join('\n') }));
  });
  const check = useTopicStep();
  const save = useTopicStep();
  const suggestion = (check.result?.status === 'Completed' ? check.result.result as IssueCheck : undefined) ?? stored(flow);

  const checkWording = async () => {
    const outcome = await check.run('Test-TopicIssue', issueParams(form));
    if (!outcome) return;
    const found = outcome.status === 'Completed' ? outcome.result as IssueCheck : undefined;
    setForm(f => ({ ...f, name: f.name || (found?.topicId ?? ''), phrase: f.phrase || (found?.domainPhrase ?? '') }));
    onSaved(false);
  };

  const approve = async () => {
    setConfirming(false);
    const outcome = await save.run('Set-TopicIssue', approveParams(form, suggestion, scope));
    if (outcome?.status === 'Completed') onSaved(true);
  };

  const raiseBudget = async (usd: number) => {
    set({ budget: String(usd) });
    const outcome = await save.run('Set-TopicIssue', { BudgetUsd: usd });
    if (outcome?.status === 'Completed') { check.clear(); onSaved(false); }
  };

  const busy = check.running || save.running;
  const actions = { onCancel: check.cancel, onRetry: () => void checkWording(), onRaiseBudget: (usd: number) => void raiseBudget(usd), onStop: check.clear, onOpenSettings };

  return (
    <SetupFrame flow={flow} stage="1" purpose="State the one question the topic is about. Everything later is drafted from it."
      onOpenStep={onOpenStep} onLeave={onLeave}
      primary={{ label: 'Approve and continue', disabled: busy || saved.loading || saved.problem !== null || !isReady(form), onPress: () => (approved ? void approve() : setConfirming(true)) }}>
      {saved.problem && <p className="topic-status topic-status--error" role="alert">⚠ {saved.problem}</p>}
      <label className="topic-field">The issue
        <textarea rows={2} maxLength={300} value={form.issue} onChange={e => set({ issue: e.target.value })} />
        <span className="topic-status-note">{form.issue.length} of 300</span>
      </label>
      <button type="button" className="btn" disabled={!form.issue.trim() || busy} onClick={() => void checkWording()}>Check wording</button>
      <StepStatusPanel running={check.running} progress={check.progress} result={check.result} actions={actions} />
      <StepStatusPanel running={false} progress={{}} result={save.result} actions={{ ...actions, onRetry: () => void approve() }} />
      {suggestion?.checks && <WordingCard check={suggestion} onUse={sentence => set({ issue: sentence })} />}
      <IssueFields form={form} set={set} idFixed={approved} />
      {confirming && (
        <div className="topic-status" role="alertdialog" aria-label="Confirm the short id">
          <p>The short id cannot change after this. Continue?</p>
          <button type="button" className="btn btn-primary" onClick={() => void approve()}>Continue</button>
          <button type="button" className="btn" onClick={() => setConfirming(false)}>Back</button>
        </div>
      )}
    </SetupFrame>
  );
}
