// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3778, t/3814: a Test my draft debate's page. It wires the store to its screens: the start, which sends nothing, the running test, and after
// it the results. It only reads and calls the store; it sends nothing itself.

import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { draftCallCounts, draftFurtherCounts } from '@lib/debate/draftTest/callCount';
import { draftEstimate } from '@lib/debate/draftTest/estimate';
import { canDebateFurther } from '@lib/debate/draftTest/further';
import { draftCheckModel } from '@lib/debate/draftTest/host';
import { estimateCost } from '@lib/ai-client/registry';
import type { BackendId, TokenUsage } from '@lib/ai-client/types';
import type { DraftTest } from '@lib/debate/draftTest/types';
import { POVER_INFO } from '@lib/debate/poverInfo';
import type { DebateSession } from '@lib/debate/types';
import { useDebateStore } from '../../hooks/useDebateStore';
import { listShortfall } from '../../hooks/useDebateStore/shared/draftList';
import { getModelRegistry } from '../../hooks/useDebateStore/shared/modelConfig';
import { backendForModelWithFallback, useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { isRunning, subscribeRunning } from '../../navigation/runningSignal';
import { useTopic } from '../../topic/TopicProvider';
import { recipientWarnings } from '../debate/draftRecipients';
import { CheckParts, type DraftRecipients } from './CheckParts';
import { DraftDebatePage } from './DraftDebatePage';
import { DraftResults, type DraftResultsProps, type ResultsView } from './DraftResults';
import { DraftRunNote } from './DraftRunNote';
import { DraftRunning } from './DraftRunning';
import { DraftTestScreen } from './DraftTestScreen';
import { useRunKey } from './DraftNoKey';
import { draftSections, numberedProblems } from './draftDebateModel';

/** The model registry's name for a company; `null` is the author's own Ollama server. */
function companyName(backend: string): string | null {
  if (backend === 'ollama') return null;
  return getModelRegistry().backends.find(b => b.id === backend)?.label ?? backend;
}

const modelCompany = (model: string): string => companyName(backendForModelWithFallback(model)) ?? 'your Ollama server';

/** t/4003: what testing these passages will cost and take, by the models the run would use. */
function estimateOf(draft: DraftTest, partIds: readonly string[], model: string, debaters: number) {
  const registry = getModelRegistry();
  const backend = backendForModelWithFallback(model) as BackendId;
  const checkModel = draftCheckModel({ model, backend }, draft.ai_companies?.check, registry)?.model ?? model;
  const price = (id: string, usage: TokenUsage) => estimateCost(registry, id, usage);
  // t/4017: Claude stores the draft and charges less to re-read it.
  return draftEstimate(draft, partIds, { debaters, model, checkModel, price, stores: backend === 'claude' });
}

/** The passages a run still has to finish: not read, or changed since. */
const unread = (draft: DraftTest): string[] => draft.agenda.filter(id => {
  const part = draft.parts.find(p => p.id === id);
  return !!part && (part.state !== 'done' || (part.debated_text !== undefined && part.debated_text !== part.text));
});

/** The section behind the screen the author is on, if it is about one. */
function partOfView(draft: DraftTest, view: ResultsView): string | undefined {
  if (view.name === 'overview' || view.name === 'finish' || view.name === 'draft') return undefined;
  return 'partId' in view ? view.partId : numberedProblems(draft)[view.at]?.part.id;
}

/** Where the debate page opens: at the passage the author came from, and at the problem when they came from one. */
const debateStart = (draft: DraftTest, view: ResultsView) =>
  ({ startPartId: partOfView(draft, view), startProblemId: view.name === 'problem' ? numberedProblems(draft)[view.at]?.problem.id : undefined });

const runBackend = (draft: DraftTest, model: string): string => draft.ai_companies?.run ?? backendForModelWithFallback(model);

/** What is said beside a run button. With no key, nothing is said about a key being used or who receives the draft. */
const runNoteOf = (noKey: boolean, model: string, debaters: number): DraftResultsProps['runNote'] => (changed, ids, buttons, lead) => (noKey ? buttons : (
  <DraftRunNote recipients={recipientsOf(changed, model)} warnings={warningsOf(changed, model)} calls={draftCallCounts(changed, ids, debaters)} lead={lead}>{buttons}</DraftRunNote>
));

/** Who receives the draft: what the author was shown and kept, or the debate's model's company alone (t/3809). */
function recipientsOf(draft: DraftTest, model: string): DraftRecipients {
  const run = companyName(draft.ai_companies?.run ?? backendForModelWithFallback(model));
  const check = draft.ai_companies?.check;
  return check ? { run, check: companyName(check) ?? 'your Ollama server' } : { run };
}

/** The warnings about those companies (t/3858). A saved second company is one the author kept. */
function warningsOf(draft: DraftTest, model: string): string[] {
  const run = draft.ai_companies?.run ?? backendForModelWithFallback(model);
  const check = draft.ai_companies?.check;
  return recipientWarnings({ run, check }, !!check);
}

/** Anything already read or debated: then "nothing has been sent" is untrue, after a restart too. */
const sentBeforeOf = (draft: DraftTest): boolean => draft.parts.some(p => p.sort !== undefined || p.state !== 'not_started');

/** A debated section whose list is missing, old or unchecked: the agenda screen says so and can redo it (t/3964#9, point 4). Anything
 *  else has a results screen, an unfinished test included. */
const needsAgenda = (draft: DraftTest): boolean => draft.agenda.every(id => draft.parts.find(p => p.id === id)?.state === 'done')
  && draft.parts.some(p => draft.agenda.includes(p.id) && listShortfall(p) !== null);

/** A part is not finished while its list is being written: shown as running, so nothing says the list is missing or empty meanwhile. */
function whileListing(draft: DraftTest, activity: string | null): DraftTest {
  const id = /^Listing the problems in part (.+)$/.exec(activity ?? '')?.[1];
  return id ? { ...draft, parts: draft.parts.map(p => (p.id === id ? { ...p, state: 'running' as const } : p)) } : draft;
}

/** t/3964: from a turn in the debate to the problem it raised. Not while a run, or the agenda screen, stands where it would open. */
function problemOpener(draft: DraftTest, busy: boolean, show: (at: number) => void) {
  if (busy || needsAgenda(draft)) return undefined;
  return (partId: string, problemId: string) => show(numberedProblems(draft).findIndex(p => p.part.id === partId && p.problem.id === problemId));
}

export function DraftTestHost({ debate, draft, runOff: shut }: {
  debate: DebateSession;
  draft: DraftTest;
  /** t/3871: why this reader may not run the draft (free tier, or a model not allowed). Set = every run button is off. */
  runOff?: ReactNode;
}) {
  const [checking, setChecking] = useState(!sentBeforeOf(draft));
  const [reading, setReading] = useState(false);
  const [view, setView] = useState<ResultsView>({ name: 'overview' });
  const [table, setTable] = useState(false);
  const [askingWhy, setAskingWhy] = useState(false);
  const busy = useSyncExternalStore(subscribeRunning, () => isRunning('debate', debate.id));
  const activity = useDebateStore(s => s.debateActivity);
  const asking = useDebateStore(s => s.debateGenerating);
  const error = useDebateStore(s => s.debateError);
  const model = useDebateStore(s => s.debateModel) || useTaxonomyStore.getState().geminiModel;
  const backend = runBackend(draft, model);
  const { runOff, noKey } = useRunKey(companyName(backend), backend, shut);
  const store = useDebateStore.getState;
  const topic = useTopic();
  const camps = debate.active_povers.filter(id => id !== 'user').map(id => ({ id, label: POVER_INFO[id as keyof typeof POVER_INFO].label, wants: topic.camps.find(c => c.key === id)?.wants }));
  const callsFor = (partIds: readonly string[]) => draftCallCounts(draft, partIds, camps.length);
  const sent = sentBeforeOf(draft);
  const shown = busy ? whileListing(draft, activity) : draft;
  const further = {
    can: (partId: string) => draft.parts.some(p => p.id === partId && canDebateFurther(p, debate.transcript)),
    calls: draftFurtherCounts(camps.length),
    onRun: (partId: string) => void store().debateDraftFurther(partId),
  };

  const campLabel = (id: string) => camps.find(c => c.id === id)?.label ?? id;
  const debated = draft.parts.some(p => p.entry_ids.length > 0);

  const askReasons = (partId: string) => {
    setAskingWhy(true);
    void store().askDraftReasons(partId).finally(() => setAskingWhy(false));
  };

  const openProblem = problemOpener(draft, busy, at => { setView({ name: 'problem', at }); setTable(false); setReading(false); });

  return (
    <>
      {error && <p className="dp-error" role="alert">{error}</p>}
      {busy && !askingWhy ? (
        <DraftRunning draft={shown} transcript={debate.transcript} camps={camps} asking={asking} activity={activity} estimate={estimateOf(draft, unread(draft), model, camps.length)} onStop={() => store().stopDebateRun()} />
      ) : reading ? (
        <DraftDebatePage {...debateStart(draft, view)} draft={draft} sections={draftSections(draft, debate.transcript)} transcript={debate.transcript} log={debate.diagnostics ?? {}} campLabel={campLabel} company={modelCompany} onBack={() => setReading(false)} onOpenProblem={openProblem} />
      ) : checking ? (
        <CheckParts
          draft={draft} sentBefore={sent} fixedNote={debate.author_private?.fixed} readers={camps.length}
          recipients={recipientsOf(draft, model)} calls={callsFor(draft.agenda)} estimate={estimateOf(draft, draft.agenda, model, camps.length)} warnings={warningsOf(draft, model)} runOff={runOff}
          actions={{
            onJoin: id => store().mergeDraftPart(id),
            onSplit: (id, at) => store().splitDraftPart(id, at),
            onFixed: (id, fixed) => store().setDraftPartFixed(id, fixed),
            onSetAgenda: ids => store().setDraftAgenda(ids),
            onStart: () => { setChecking(false); void store().debateDraftAgenda(); },
            onBack: () => (sent ? setChecking(false) : store().closeDebate()),
          }}
        />
      ) : !table && !needsAgenda(draft) ? (
        <DraftResults
          draft={draft} title={debate.title} transcript={debate.transcript} camps={camps} view={view} onView={setView}
          runNote={runNoteOf(noKey, model, camps.length)}
          asking={askingWhy} runOff={runOff}
          actions={{
            onAnswer: (partId, problemId, answer) => store().setDraftAnswer(partId, problemId, answer),
            onTest: id => void store().debateDraftPart(id),
            onTestRest: () => void store().debateDraftAgenda(),
            onAnswerPassage: (partId, problemId, text) => store().answerDraftWithPassage(partId, problemId, text),
            onEditSection: (id, text) => store().editDraftText(id, text),
            onUndo: id => store().undoDraftChange(id).undone,
            onAskReasons: askReasons,
            onReadDebate: () => setReading(true),
            onShowTable: () => setTable(true),
            onClose: () => store().closeDebate(),
          }}
        />
      ) : (
        <>
        {table && !needsAgenda(draft) && <button type="button" className="dp-link" onClick={() => setTable(false)}>Back to what the critics raised</button>}
        <DraftTestScreen
          draft={shown} title={debate.title} camps={camps} callsFor={callsFor} busy={busy} activity={activity} runOff={runOff} further={further}
          agenda={{
            onSetAgenda: ids => store().setDraftAgenda(ids),
            onDebatePart: id => void store().debateDraftPart(id),
            onDebateAll: () => void store().debateDraftAgenda(),
            onStop: () => store().stopDebateRun(),
            onCheckParts: () => setChecking(true),
          }}
          problems={{ onAnswer: (partId, problemId, answer) => store().setDraftAnswer(partId, problemId, answer) }}
          onFields={(partId, problemId, fields) => store().setDraftProblemFields(partId, problemId, fields)}
          onReadDebate={debated ? () => setReading(true) : undefined}
        />
        </>
      )}
    </>
  );
}
