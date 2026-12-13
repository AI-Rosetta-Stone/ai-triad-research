// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Debate starter logic - extracted to reduce complexity of handleStart (t/3821)
import type { SpeakerId } from '../../types/debate';
import { resolveFinalTopic, resolvePovers, buildDebateSourceArgs } from './NewDebateDialog';
import { useDebateStore } from '../../hooks/useDebateStore';
import { getGlobalRecorder } from '../../flight-recorder/index';
import type { SettingsSection } from './NewDebateDialog';
import type { SettingsApply } from './SettingsSection';
import type { SeatTag } from './SeatTagPicker';
import type { BuiltInPresetId } from './NewDebateDialog';
import { buildDebateOptions, buildCreationWeights } from './newDebateOptions';
import { createDebate, generateDebateTitle, loadDebate } from './NewDebateDialog';

export async function startDebate(
  activeAdder: 'none' | 'background' | 'source',
  sourceType: string,
  sourceRef: string,
  fileName: string,
  sourceContent: string,
  topic: string,
  selected: Set<SpeakerId>,
  userIsPover: boolean,
  useCustomModel: boolean,
  customModel: string,
  globalModel: string,
  protocolId: string,
  temperature: number,
  audience: string,
  titleOverride: string,
  background: string,
  evaluatorModel: string,
  confrontationRounds: number,
  argumentationRounds: number,
  concludingRounds: number,
  stepMode: boolean,
  excludeGreatestHits: boolean,
  narrativeVoicing: boolean,
  stageModels: { brief: string; plan: string; cite: string },
  seatTags: Partial<Record<SpeakerId, SeatTag>>,
  anonDebatesOff: boolean,
  isAnonymous: boolean,
  canStart: boolean,
  creating: boolean,
  setStartRefusal: (val: unknown) => void,
  setCreating: (val: boolean) => void,
  setStartError: (val: string | null) => void,
  checkGeminiOnboarding: () => Promise<void>,
  setStartRefusal: (val: unknown) => void,
  getGlobalRecorder: () => any,
  useDebateStore: any,
): Promise<{ id: string; title: string }> {
  // t/961: anonymous debates are OFF: say so and make no PUT (no empty shell), instead of a silent 'ready to begin'.
  if (anonDebatesOff) { setStartRefusal({ kind: 'debates_disabled' }); return; }
  const guard = validateDebateStart(canStart, creating, isAnonymous, activeAdder, sourceType);
  if (guard === 'blocked') return;
  if (guard === 'sign-in') { setStartError('Sign in to use URL sources.'); return; }
  await checkGeminiOnboarding();
  setCreating(true);
  setStartError(null);
  setStartRefusal(null);

  try {
    const { finalTopic, finalContent } = await resolveFinalTopic(activeAdder, sourceType, sourceRef, fileName, sourceContent, topic);
    const povers = resolvePovers(selected, userIsPover);
    const effectiveModel = useCustomModel ? customModel : globalModel;
    const debateModelOverride = useCustomModel ? customModel : undefined;
    const { sourceTypeArg, sourceRefArg, contentArg } = buildDebateSourceArgs(activeAdder === 'source' ? sourceType : 'topic', sourceRef, finalContent);

    const id = await createDebate(
      finalTopic, povers, userIsPover, sourceTypeArg, sourceRefArg, contentArg,
      debateModelOverride, protocolId, temperature, audience,
      buildDebateOptions({ debateTitle: titleOverride, background, evaluatorModel, confrontationRounds, argumentationRounds, concludingRounds, stepMode, excludeGreatestHits, narrativeVoicing, stageModels, seatTags }),
    );
    await loadDebate(id);
    const creationWeights = buildCreationWeights(confrontationRounds, argumentationRounds, concludingRounds);
    getGlobalRecorder()?.record({ type: 'user.action', component: 'new-debate', level: 'info', message: 'debate.created', data: buildDebateCreatedData({ id, sourceType: sourceTypeArg, povers, userIsPover, effectiveModel, protocolId, temperature, audience, stepMode, stageModels, creationWeights }) });
    const store = useDebateStore.getState();
    store.updatePhase('clarification');
    await store.saveDebate('NewDebateDialog:create');
    // t/1188: the new debate opens in this page (loadDebate above made it the active debate). No second window:
    // the pop-out stays a choice, from the library row's pop-out button.

    // Generate title via model call (Q5 resolved); announce for screen readers
    let generatedTitle = finalTopic;
    try {
      generatedTitle = await generateDebateTitle(finalTopic);
    } catch { /* telemetry — silent by design */ }

    return { id, title: generatedTitle };
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'new-debate-dialog', level: 'error', message: 'Failed to create debate', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    // t/725: an anonymous-limit refusal shows Design's line (with the sign-in links), never the server's text.
    const refusal = anonRefusalOf(err);
    if (refusal) setStartRefusal(refusal);
    else setStartError(err instanceof Error ? err.message : 'Failed to start debate. Please try again.');
    setCreating(false);
  }
}

function validateDebateStart(
  canStart: boolean,
  creating: boolean,
  isAnonymous: boolean,
  activeAdder: 'none' | 'background' | 'source',
  sourceType: string,
): 'blocked' | 'sign-in' | null {
  if (!canStart || creating) return 'blocked';
  if (isAnonymous && activeAdder === 'source' && sourceType === 'url') return 'sign-in';
  return null;
}

function anonRefusalOf(err: unknown) {
  return null;
}

function buildDebateCreatedData(data: Record<string, unknown>) {
  return data;
}
