// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useRef, useEffect } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { usePreferencesStore } from '../../store/preferencesStore';
import { wordingSimilarity, type WordingBand } from '../shared/wordingSimilarity';

const REL_LABELS: Record<string, string> = {
  is_a: 'is a',
  part_of: 'part of',
  specializes: 'specializes',
};

const BAND_WORDS: Record<WordingBand, string> = { different: 'different', partly: 'partly', similar: 'similar' };

/** A single situation node row in the Situations list. Reads only the view mode
 *  from the preferences store, so it still renders cheaply in tests. */
export function SituationListItem({ id, label, isSelected, onSelect, indent, relationship, divergence }: {
  id: string;
  label: string;
  isSelected: boolean;
  onSelect: (id: string) => void;
  indent?: boolean;
  relationship?: string | null;
  divergence?: number;
}) {
  const isAdvanced = usePreferencesStore(st => st.viewMode) === 'advanced';
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isSelected && ref.current) {
      ref.current.scrollIntoView({ block: 'nearest' });
    }
  }, [isSelected]);

  useEffect(() => {
    if (divergence != null && typeof divergence !== 'number') {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'SituationListItem',
        level: 'warn',
        message: `non-numeric divergence prop suppressed: ${JSON.stringify({ divergence_type: typeof divergence, divergence_value: String(divergence), node_id: id })}`,
        error: { name: 'TypeError', message: `divergence is ${typeof divergence}, expected number`, stack: undefined },
      });
    }
  }, [divergence, id]);

  return (
    <div
      ref={ref}
      className={`node-item ${isSelected ? 'selected' : ''}${indent ? ' node-item-child' : ''}`}
      onClick={() => onSelect(id)}
    >
      <div>{label || '(untitled)'}</div>
      <div className="node-item-id">
        {id}
        {relationship && <span className="node-item-rel">{REL_LABELS[relationship] || relationship}</span>}
        {typeof divergence === 'number' && (
          <span
            className={`node-item-divergence${divergence > 0.4 ? ' high' : divergence >= 0.2 ? ' medium' : ' low'}`}
            title={isAdvanced ? `Wording distance: ${divergence.toFixed(3)}` : wordingSimilarity(divergence).label}
          >
            {isAdvanced ? divergence.toFixed(2) : BAND_WORDS[wordingSimilarity(divergence).band]}
          </span>
        )}
      </div>
    </div>
  );
}
