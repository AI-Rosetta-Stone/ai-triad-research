// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { StateCreator } from 'zustand';
import type { DebateStore } from '../types';
import { parseAtMentionIn } from '@lib/debate/helpers';
import { storeTopic } from '../shared/storeTopic';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { createStoppableDebateGuard } from '../shared/guards';
import { getConfiguredModel } from '../shared/modelConfig';
import {
  inactiveTargetError,
  selectRespondingPovers,
  stopsAfterFirstResponder,
  respondToQuestion,
  hasSynthesisEntry,
  isMissingSynthesisError,
  finishNewsReportFailure,
} from './debateLoopTurn';

export interface DebateLoopSlice {
  askQuestion: (input: string) => Promise<void>;
  generateNewsReport: () => Promise<void>;
  clearEnrichmentStatus: (nodeId: string) => void;
}

export const createDebateLoopSlice: StateCreator<DebateStore, [], [], DebateLoopSlice> = (set, get) => ({
  askQuestion: async (input: string) => {
    const { activeDebate, addTranscriptEntry, saveDebate } = get();
    if (!activeDebate || !input.trim()) return;

    const isStillValid = createStoppableDebateGuard(get);
    set({ debateError: null, debateWarnings: [] });

    // Parse @-mentions to determine targets
    const { targets, cleanedInput } = parseAtMentionIn(storeTopic(), input); // t/3347: a mention names a camp of the open topic

    // Validate targets are active POVers
    const targetError = inactiveTargetError(activeDebate, targets);
    if (targetError) {
      set({ debateError: targetError });
      return;
    }

    // Add user's question to transcript
    addTranscriptEntry({
      type: 'question',
      speaker: 'user',
      content: input,
      taxonomy_refs: [],
      addressing: targets.length === 1 ? targets[0] : 'all',
    });

    const model = getConfiguredModel();
    const topic = activeDebate.topic.final;

    // Determine which AI POVers should respond
    const respondingPovers = selectRespondingPovers(activeDebate, targets);

    if (respondingPovers.length === 0) {
      // User targeted themselves or no AI POVers — nothing to generate
      await saveDebate('askQuestion:noResponders');
      return;
    }

    // Generate responses sequentially so each sees prior responses
    for (const poverId of respondingPovers) {
      set({ debateGenerating: poverId, debateStepStartedAt: Date.now() });
      const proceed = await respondToQuestion({ activeDebate, poverId, targets, cleanedInput, topic, model, get, set, isStillValid });
      if (!proceed) return;

      // Socratic step mode (t/2516): one AI response per user question. Break after the
      // first responder so generation pauses for the user's next question instead of
      // letting the remaining respondingPovers auto-run. Placed at the end of the loop
      // body (after the try/catch) so exactly one turn is produced even if it errored.
      // protocol_id + step_mode are set at debate creation and don't change mid-turn.
      if (stopsAfterFirstResponder(activeDebate)) {
        break;
      }
    }

    set({ debateGenerating: null });
    await saveDebate('askQuestion:end');
  },

  generateNewsReport: async () => {
    const { activeDebate } = get();
    if (!activeDebate) return;
    if (!hasSynthesisEntry(activeDebate)) {
      set({ newsReportError: 'A synthesis must exist before generating a news report.' });
      return;
    }
    set({ newsReportLoading: true, newsReportError: null, newsReport: null });
    try {
      const result = await api.generateNewsReport(activeDebate.id);
      set({ newsReport: result.article, newsReportLoading: false });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const isMissingSynthesis = isMissingSynthesisError(errMsg);
      getGlobalRecorder()?.record({
        type: 'system.error',
        debate_id: activeDebate?.id,
        component: 'debate-store',
        level: isMissingSynthesis ? 'warn' : 'error',
        message: isMissingSynthesis ? 'News report failed — synthesis not persisted, attempting save & retry' : 'News report generation failed',
        error: { name: (err as Error).name ?? 'Error', message: errMsg, stack: (err as Error).stack },
      });
      await finishNewsReportFailure(errMsg, activeDebate, get, set);
    }
  },

  clearEnrichmentStatus: (nodeId: string) => {
    const current = { ...get().enrichmentStatus };
    delete current[nodeId];
    set({ enrichmentStatus: current });
  },
});
