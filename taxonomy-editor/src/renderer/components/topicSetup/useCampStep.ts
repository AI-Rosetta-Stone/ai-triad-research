// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341 step 3: the state and the commands of the perspectives screen.

import { useEffect, useState } from 'react';
import { cardsFrom, toSaved, type CampCardValue, type CampDraft, type Contrast } from './campDraft';
import { typedDraft, useStepDraft } from './useStepDraft';
import { useTopicStep } from './useTopicStep';
import type { SetupFlow } from './setupTypes';

interface Suggested {
  camps?: { camps?: unknown; subjectLike?: { campKey?: string }[] };
  contrast?: { contrast?: Contrast[] };
}

const suggestedIn = (flow: SetupFlow | null): Suggested =>
  (flow?.stages['3']?.draft as { suggested?: Suggested } | undefined)?.suggested ?? {};

/** Runs already folded into the cards: a finished run is kept after the person leaves, and must not be applied a second time. */
const applied = new WeakSet<object>();

export function useCampStep(flow: SetupFlow | null, onSaved: (approved: boolean) => void) {
  const typed = typedDraft<CampDraft>(flow, '3');
  const suggested = suggestedIn(flow);
  const [draft, setDraft] = useState<CampDraft>(() => typed ?? { camps: cardsFrom(suggested.camps?.camps) });
  const [changed, setChanged] = useState(false);
  const find = useTopicStep('camps-find');
  const save = useTopicStep('camps-save');
  const store = useStepDraft(flow, '3', draft, changed, () => onSaved(false));

  // A proposal fills empty cards only: what the person has is theirs. An effect, so a run that finishes after they left still lands.
  const found = find.result?.status === 'Completed' ? find.result : null;
  useEffect(() => {
    if (!found || applied.has(found)) return;
    applied.add(found);
    const proposed = cardsFrom((found.result as { camps?: unknown } | undefined)?.camps);
    setDraft(current => (current.camps.length ? current : { ...current, camps: proposed }));
  }, [found]);

  // A failed save's message belongs to what was on screen then: an edit or leaving drops it.
  const edit = (next: CampDraft) => { save.clear(); setChanged(true); setDraft(next); };
  const setCamp = (at: number, camp: CampCardValue) => edit({ ...draft, camps: draft.camps.map((c, i) => (i === at ? camp : c)) });
  const leave = (go: () => void) => { save.clear(); void store.leave(go); };

  const run = async (params: Record<string, unknown>) => {
    const outcome = await find.run('Find-TopicCamp', params);
    if (outcome?.status === 'Completed') onSaved(false);
  };
  const suggest = () => run({});
  const showPair = (ids: [string, string]) => run({ ContrastSubtopic: ids });

  const raiseBudget = async (usd: number) => {
    const outcome = await save.run('Set-TopicIssue', { BudgetUsd: usd });
    if (outcome?.status === 'Completed') { find.clear(); onSaved(false); }
  };

  const approve = async () => {
    const taken = store.taking();
    const outcome = await save.run('Set-TopicCamp', { Camp: draft.camps.map(toSaved), PolicyActions: !!draft.policyActions, FactCheck: !!draft.factCheck });
    if (outcome?.status === 'Completed') { taken(); setChanged(false); onSaved(true); }
  };

  /** What was approved (topic.json), shown unless the person has typed since. */
  const showSaved = (read: { camps: unknown; policyActions: boolean; empiricalFactCheck: boolean }) => {
    if (typed) return;
    setDraft({ camps: cardsFrom(read.camps), policyActions: read.policyActions, factCheck: read.empiricalFactCheck });
  };

  return {
    showSaved, draft, find, save, store, edit, setCamp, leave, suggest, showPair, raiseBudget, approve,
    contrast: suggested.contrast?.contrast ?? [],
    subjectLike: (suggested.camps?.subjectLike ?? []).map(s => s.campKey ?? ''),
  };
}
