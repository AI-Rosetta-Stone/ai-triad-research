// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 4 (docs/ux/new-topic-flow.md 3.4): the tool drafts starting points; the person decides each one.

import { useState } from 'react';
import { api } from '@bridge';
import { CostNote } from './CostNote';
import { DraftFailure } from './DraftFailure';
import { SetupFrame } from './SetupFrame';
import { StartingList } from './StartingList';
import { StepStatusPanel } from './StepStatusPanel';
import { Unsaved } from './Unsaved';
import { CATEGORIES, SITUATIONS, STATE_WORDS, groupsOf, type Point, type PointState } from './startingPoints';
import { useSavedRead } from './useSavedRead';
import { useStartingStep } from './useStartingStep';
import type { SetupFlow, StageId } from './setupTypes';

interface Filters { pov: string; category: string; state: PointState | '' }
/** Until the person picks a state, the view starts on what is not decided, and on everything once nothing is left. */
type Picked = Omit<Filters, 'state'> & { state: Filters['state'] | null };

// Situations belong to no one perspective or category, so those two filters are neither shown nor applied to them.
const matches = (f: Filters) => (p: Point) => (!f.pov || p.pov === f.pov) && (!f.category || p.category === f.category) && (!f.state || p.state === f.state);

function FilterRow({ filters, onChange, points, camps, campName }: { filters: Filters; onChange: (next: Filters) => void; points: boolean; camps: string[]; campName: (key: string) => string }) {
  return (
    <div className="topic-point-filters">
      {points && <>
      <label>Perspective <select value={filters.pov} onChange={e => onChange({ ...filters, pov: e.target.value })}>
        <option value="">All</option>
        {camps.map(camp => <option key={camp} value={camp}>{campName(camp)}</option>)}
      </select></label>
      <label>Category <select value={filters.category} onChange={e => onChange({ ...filters, category: e.target.value })}>
        <option value="">All</option>
        {CATEGORIES.map(category => <option key={category} value={category}>{category}</option>)}
      </select></label>
      </>}
      <label>State <select value={filters.state} onChange={e => onChange({ ...filters, state: e.target.value as Filters['state'] })}>
        <option value="">All</option>
        {(Object.keys(STATE_WORDS) as PointState[]).map(state => <option key={state} value={state}>{STATE_WORDS[state]}</option>)}
      </select></label>
    </div>
  );
}

function Refused({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="topic-status topic-status--warning" role="alert">
      <p><strong>⚠ Some decisions were not applied</strong></p>
      <ul>{lines.map(line => <li key={line}>{line}</li>)}</ul>
    </div>
  );
}

function Review({ step, camps, campName, busy }: { step: ReturnType<typeof useStartingStep>; camps: string[]; campName: (key: string) => string; busy: boolean }) {
  const [filters, setFilters] = useState<Picked>({ pov: '', category: '', state: null });
  const shown: Filters = { ...filters, state: filters.state ?? (step.points.some(p => p.state === 'undecided') ? 'undecided' : '') };
  const [tab, setTab] = useState<'points' | 'situations'>('points');
  const inTab = step.points.filter(p => (p.pov === SITUATIONS) === (tab === 'situations'));
  return (
    <>
      <div className="topic-point-bar">
        <p aria-live="polite">{step.decided} of {step.points.length} decided</p>
        <button type="button" className="btn btn-primary" disabled={busy || step.toApply === 0} onClick={() => void step.applyDecided()}>Apply {step.toApply} decided</button>
      </div>
      <p className="topic-status-note">No model is called when you decide. Keys: J and K move, A accepts, E edits, R rejects.</p>
      <div role="tablist" aria-label="Kind of starting point" className="topic-point-tabs">
        <button type="button" role="tab" aria-selected={tab === 'points'} className="btn" onClick={() => setTab('points')}>Starting points</button>
        <button type="button" role="tab" aria-selected={tab === 'situations'} className="btn" onClick={() => setTab('situations')}>Situations</button>
      </div>
      <FilterRow filters={shown} onChange={setFilters} points={tab === 'points'} camps={camps} campName={campName} />
      <StartingList groups={groupsOf(inTab, camps)} visible={matches(tab === 'situations' ? { ...shown, pov: '', category: '' } : shown)} campName={campName} busy={busy} decide={step.decide} />
    </>
  );
}

/** What has no drafted point is named and can be drafted on its own, after a stopped run or a restart too. */
function MissingPoints({ parts, all, campName, busy, onDraft }: { parts: string[]; all: boolean; campName: (key: string) => string; busy: boolean; onDraft: () => void }) {
  if (!parts.length) return null;
  return (
    <>
      {!all && <p>No starting points yet for {parts.map(part => (part === SITUATIONS ? 'Situations' : campName(part))).join(', ')}.</p>}
      <button type="button" className="btn btn-primary" disabled={busy} onClick={onDraft}>{all ? 'Draft starting points' : 'Draft the missing starting points'}</button>
      <CostNote command="New-TopicSeed" runs={all ? undefined : parts.map(part => ({ Camp: part }))} />
    </>
  );
}

const continueLabel = (approved: boolean, points: Point[]) => {
  if (approved) return 'Continue';
  return `Continue (${points.some(p => p.state === 'undecided') ? 'decide all' : 'apply your decisions'} first)`;
};

export function StartingStep({ flow, onOpenStep, onLeave, onSaved, onOpenSettings }: {
  flow: SetupFlow | null;
  onOpenStep: (stage: StageId) => void;
  onLeave: () => void;
  onSaved: (approved: boolean) => void;
  onOpenSettings: () => void;
}) {
  const step = useStartingStep(flow, onSaved);
  const { draft, apply, store, points } = step;
  const [names, setNames] = useState<Record<string, string>>({});
  useSavedRead(() => api.readTopicSetupCamps(), found => setNames(Object.fromEntries(found.camps.map(c => [c.key, c.label]))));
  const campName = (key: string) => names[key] ?? key;
  const busy = draft.running || apply.running || store.saving;
  const approved = flow?.stages['4']?.state === 'approved';
  const camps = Object.keys(names);
  const actions = { onCancel: draft.cancel, onRetry: () => void step.suggest(camps), onRaiseBudget: (usd: number) => void step.raiseBudget(usd), onStop: draft.clear, onOpenSettings };

  return (
    <SetupFrame flow={flow} stage="4" purpose="Decide each starting point. Nothing here has a document behind it yet."
      onOpenStep={stage => step.leave(() => onOpenStep(stage))} onLeave={() => step.leave(onLeave)}
      primary={{ label: continueLabel(approved, points), disabled: !approved || busy, onPress: () => onSaved(true) }}>
      <DraftFailure failure={store.failure} onLeaveAnyway={store.leaveAnyway} onStay={store.dismiss} />
      <Unsaved show={store.unsaved && !store.failure} what="decisions" onRetry={() => void store.flush()} />
      {step.problem && <p className="topic-status topic-status--error" role="alert">⚠ {step.problem}</p>}
      {!step.loading && !step.problem && !draft.running && camps.length > 0 && (
        <MissingPoints parts={step.missingIn(camps)} all={points.length === 0} campName={campName} busy={busy} onDraft={() => void step.suggest(camps)} />
      )}
      <StepStatusPanel running={draft.running} progress={draft.progress} result={draft.result} actions={actions} />
      <StepStatusPanel running={false} progress={{}} result={apply.result} actions={{ ...actions, onRetry: () => void step.applyDecided() }} />
      {apply.running && <p role="status">Applying your decisions. This can take a few minutes.</p>}
      <Refused lines={step.failures} />
      {points.length > 0 && <Review step={step} camps={camps} campName={campName} busy={busy} />}
    </SetupFrame>
  );
}
