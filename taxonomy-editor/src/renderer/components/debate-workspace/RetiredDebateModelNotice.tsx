// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState } from 'react';
import { DEFAULT_MODEL } from '@lib/ai-client/defaults';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTaxonomyStore, MODELS_BY_BACKEND, isRegisteredModelId } from '../../hooks/useTaxonomyStore';
import { findRetiredDebateModels, replaceRetiredDebateModels } from './retiredDebateModels';
import './RetiredDebateModelNotice.css';

/** t/3015: a saved debate names a model the registry no longer lists. Say so and let the person pick a current
 *  one; nothing changes until they do. Finished debates and read-only (community) views show nothing. */
export function RetiredDebateModelNotice() {
  const activeDebate = useDebateStore((s) => s.activeDebate);
  const communityReadOnly = useDebateStore((s) => s.communityReadOnly);
  const saveDebate = useDebateStore((s) => s.saveDebate);
  const defaultModel = useTaxonomyStore((s) => s.geminiModel) || DEFAULT_MODEL;
  const entries = Object.values(MODELS_BY_BACKEND).flat();
  const [choice, setChoice] = useState<string | null>(null);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);

  if (!activeDebate || communityReadOnly || activeDebate.phase === 'closed') return null;
  // Retired = absent from the whole registry (read on every render, so a refresh is seen); the picker list is only the choices.
  const retired = findRetiredDebateModels(activeDebate, { has: (id: string) => isRegisteredModelId(id) });
  if (retired.length === 0) return null;
  const key = `${activeDebate.id}:${retired.join(',')}`;
  if (dismissedFor === key) return null;

  const pickable = new Set<string>(entries.map((m) => m.value));
  const replacement = choice && pickable.has(choice) ? choice : pickable.has(defaultModel) ? defaultModel : entries[0]?.value;
  const names = retired.join(', ');

  const accept = () => {
    if (!replacement) return;
    useDebateStore.setState((s) => {
      if (!s.activeDebate) return {};
      const next = replaceRetiredDebateModels(s.activeDebate, retired, replacement);
      return {
        activeDebate: { ...s.activeDebate, ...next },
        ...(next.debate_model && next.debate_model !== s.activeDebate.debate_model ? { debateModel: next.debate_model } : {}),
      };
    });
    void saveDebate('RetiredDebateModelNotice:replace');
  };

  return (
    <div className="retired-debate-model-notice" role="region" aria-label="Retired model" aria-live="polite">
      <span className="retired-debate-model-notice-text">
        This debate was set up with {retired.length === 1 ? 'a model that is' : 'models that are'} no longer available: {names}. Choose a
        current model to continue with. Turns already written keep the model that produced them.
      </span>
      <label className="retired-debate-model-notice-pick">
        <span className="retired-debate-model-notice-label">Replacement model</span>
        <select className="retired-debate-model-notice-select" value={replacement ?? ''} onChange={(e) => setChoice(e.target.value)}>
          {entries.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
      </label>
      <button type="button" className="btn btn-sm btn-primary retired-debate-model-notice-accept" onClick={accept}>Switch to this model</button>
      <button
        type="button"
        className="retired-debate-model-notice-dismiss"
        onClick={() => setDismissedFor(key)}
        aria-label="Dismiss retired-model notice"
      >
        &times;
      </button>
    </div>
  );
}
