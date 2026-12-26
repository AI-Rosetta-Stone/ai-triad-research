// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 4: the state and the commands of the starting-points screen.

import { useState } from 'react';
import { api } from '@bridge';
import type { TopicApplyResult } from '../../../shared/topicSetupContract';
import { SITUATIONS, decisionsByFile, errorLine, pointsFrom, type Choice, type Choices, type SeedFile } from './startingPoints';
import { typedDraft, useStepDraft } from './useStepDraft';
import { useSavedRead } from './useSavedRead';
import { useTopicStep } from './useTopicStep';
import type { SetupFlow } from './setupTypes';

export function useStartingStep(flow: SetupFlow | null, onSaved: (approved: boolean) => void) {
  const [choices, setChoices] = useState<Choices>(() => typedDraft<{ choices?: Choices }>(flow, '4')?.choices ?? {});
  const [changed, setChanged] = useState(false);
  const [files, setFiles] = useState<SeedFile[]>([]);
  const [failures, setFailures] = useState<string[]>([]);
  const [refusedKeys, setRefusedKeys] = useState<ReadonlySet<string>>(new Set());
  const [reads, setReads] = useState(0);
  const draft = useTopicStep('seed-draft');
  const apply = useTopicStep('seed-apply');
  const store = useStepDraft(flow, '4', { choices }, changed, () => onSaved(false));
  const saved = useSavedRead(() => api.readTopicSetupSeeds(), found => setFiles(found.files), reads);
  const points = pointsFrom(files, choices);

  const reread = () => { setReads(n => n + 1); onSaved(false); };

  const decide = (key: string, choice: Choice | null) => {
    setChanged(true);
    setRefusedKeys(current => new Set([...current].filter(k => k !== key))); // decided again, so no longer the refused decision
    setChoices(current => {
      const next = { ...current };
      if (choice) next[key] = choice; else delete next[key];
      return next;
    });
  };

  /** The perspectives, and the situations, with no drafted point. */
  const missingIn = (camps: string[]) => [...camps, SITUATIONS].filter(part => !points.some(p => p.pov === part));

  /** Everything when nothing is drafted; else only the missing parts, one run each, so no finished part is paid for twice. */
  const suggest = async (camps: string[]) => {
    await store.flush();
    const runs = points.length === 0 ? [{}] : missingIn(camps).map(part => ({ Camp: part }));
    for (const params of runs) {
      const outcome = await draft.run('New-TopicSeed', params);
      if (outcome) reread();
      if (outcome?.status !== 'Completed') break;
    }
  };

  const applyDecided = async () => {
    setFailures([]);
    setRefusedKeys(new Set());
    await store.flush(); // not alongside the command: both write the topic's setup record
    const refused: string[] = [];
    const keys = new Set<string>();
    for (const params of decisionsByFile(points, choices)) {
      const outcome = await apply.run('Approve-TaxonomyProposal', params);
      if (outcome?.status !== 'Completed') break;
      const result = outcome.result as TopicApplyResult | undefined;
      for (const failure of result?.failures ?? []) {
        const point = points.find(p => p.file === params.File && p.index === failure.index);
        if (point) keys.add(point.key);
        const label = point?.label ?? `Item ${failure.index + 1}`;
        refused.push(`${label}: ${errorLine(failure.reason)}`);
      }
    }
    setFailures(refused);
    setRefusedKeys(keys);
    reread();
  };

  const raiseBudget = async (usd: number) => {
    const outcome = await draft.run('Set-TopicIssue', { BudgetUsd: usd });
    if (outcome?.status === 'Completed') { draft.clear(); onSaved(false); }
  };

  const leave = (go: () => void) => { void store.leave(go); };

  return {
    points, choices, decide, suggest, missingIn, applyDecided, raiseBudget, leave, store, draft, apply, failures, refusedKeys,
    loading: saved.loading, problem: saved.problem,
    toApply: decisionsByFile(points, choices).reduce((n, f) => n + f.Decision.length, 0),
    decided: points.filter(p => p.state !== 'undecided').length,
  };
}
