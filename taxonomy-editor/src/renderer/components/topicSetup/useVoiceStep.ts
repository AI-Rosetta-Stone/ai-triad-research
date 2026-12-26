// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 5: the state and the commands of the voices screen.

import { useState } from 'react';
import { api } from '@bridge';
import { typedDraft, useStepDraft } from './useStepDraft';
import { useSavedRead } from './useSavedRead';
import { useTopicStep } from './useTopicStep';
import { toSave, type Voice } from './voiceDraft';
import type { SetupFlow } from './setupTypes';

type Voices = Record<string, Voice>;

const suggestedIn = (flow: SetupFlow | null): Voices =>
  (flow?.stages['5']?.draft as { suggested?: { personas?: Voices } } | undefined)?.suggested?.personas ?? {};

export function useVoiceStep(flow: SetupFlow | null, onSaved: (approved: boolean) => void) {
  const [typed, setTyped] = useState<Voices>(() => typedDraft<{ personas?: Voices }>(flow, '5')?.personas ?? {});
  const [changed, setChanged] = useState(false);
  const [approved, setApproved] = useState<Voices>({});
  const [camps, setCamps] = useState<string[]>([]);
  const [reads, setReads] = useState(0);
  const draft = useTopicStep('voices-draft');
  const save = useTopicStep('voices-save');
  const store = useStepDraft(flow, '5', { personas: typed }, changed, () => onSaved(false), draft.running || save.running);
  const saved = useSavedRead(() => api.readTopicSetupVoices(), found => {
    setCamps(found.voices.map(v => v.camp));
    setApproved(Object.fromEntries(found.voices.flatMap(v => (v.persona ? [[v.camp, v.persona]] : []))));
  }, reads);
  const suggested = suggestedIn(flow);

  /** What the person has typed, else what is approved, else the tool's draft. */
  const voiceOf = (camp: string): Voice | undefined => typed[camp] ?? approved[camp] ?? suggested[camp];

  const edit = (camp: string, voice: Voice) => { save.clear(); setChanged(true); setTyped(current => ({ ...current, [camp]: voice })); };

  const suggest = async () => {
    const outcome = await draft.run('New-CampPersona', {});
    if (outcome) onSaved(false);
  };

  const approve = async (camp: string) => {
    const voice = voiceOf(camp);
    if (!voice) return;
    await store.flush();
    const outcome = await save.run('Set-CampPersona', { Camp: camp, Persona: toSave(voice) });
    if (outcome?.status !== 'Completed') return;
    setChanged(true); // so a copy of this voice left in the step's draft does not come back over the approved one
    setTyped(current => { const { [camp]: _approved, ...rest } = current; return rest; });
    setReads(n => n + 1);
    onSaved(false);
  };

  const raiseBudget = async (usd: number) => {
    const outcome = await save.run('Set-TopicIssue', { BudgetUsd: usd });
    if (outcome?.status === 'Completed') { draft.clear(); onSaved(false); }
  };

  return {
    camps, voiceOf, edit, suggest, approve, raiseBudget, store, draft, save,
    leave: (go: () => void) => { void store.leave(go); },
    isApproved: (camp: string) => camp in approved && !(camp in typed),
    drafted: camps.some(camp => voiceOf(camp)),
    loading: saved.loading, problem: saved.problem,
  };
}
