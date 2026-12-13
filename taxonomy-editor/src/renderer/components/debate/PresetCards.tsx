// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// PresetCard component - extracted to reduce complexity of PresetCards (t/3821)
import type { BuiltInPresetId } from './NewDebateDialog';
import { SCREEN_A_PRESETS, ANON_PRESET_LOCKED_TIME } from './NewDebateDialog';
import type { PresetId } from './NewDebateDialog';
import { isAnonLockedPreset } from './NewDebateAnon';

interface PresetCardProps {
  p: typeof SCREEN_A_PRESETS[0];
  idx: number;
  isSelected: boolean;
  isCustom: boolean;
  isAnonymous: boolean;
  handleSelect: (id: BuiltInPresetId) => void;
}

function PresetCard({ p, idx, isSelected, isCustom, isAnonymous, handleSelect }: PresetCardProps) {
  const locked = isAnonLockedPreset(isAnonymous, p.id);
  
  return (
    <div
      key={p.id}
      className={`ndd-preset-card${isSelected && !isCustom ? ' ndd-preset-card--selected' : ''}${locked ? ' ndd-preset-card--locked' : ''}`}
      role="radio"
      aria-disabled={locked || undefined}
      aria-checked={isSelected && !isCustom}
      tabIndex={isSelected && !isCustom ? 0 : -1}
      onClick={() => handleSelect(p.id)}
    >
      <div className="ndd-preset-card-header">
        {isSelected && !isCustom && <span className="ndd-preset-check" aria-hidden="true">✓</span>}
        <span className="ndd-preset-label">{p.label}</span>
      </div>
      <span className="ndd-preset-summary">{p.summary}</span>
      {locked
        ? <span className="ndd-preset-time">{ANON_PRESET_LOCKED_TIME}</span>
        : p.estimatedMinutes !== undefined && <span className="ndd-preset-time">~{p.estimatedMinutes} min</span>}
    </div>
  );
}

export function PresetCards({ basePreset, isCustom, isAnonymous, onSelect: selectPreset }: {
  basePreset: BuiltInPresetId; isCustom: boolean; isAnonymous: boolean; onSelect: (id: BuiltInPresetId) => void;
}) {
  const activeId: PresetId = isCustom ? 'custom' : basePreset;
  // t/725: an anonymous visitor can't pick Deep dive or Socratic; the cards stay visible, aria-disabled and focusable.
  const handleSelect = (id: BuiltInPresetId) => { if (!isAnonLockedPreset(isAnonymous, id)) selectPreset(id); };
  
  const renderPreset = (p: typeof SCREEN_A_PRESETS[0], idx: number) => {
    const isSelected = activeId === p.id;
    return <PresetCard p={p} idx={idx} isSelected={isSelected} isCustom={isCustom} isAnonymous={isAnonymous} handleSelect={handleSelect} />;
  };
  
  return (
    <div className="ndd-preset-group" role="radiogroup" aria-label="Debate preset">
      {SCREEN_A_PRESETS.map(renderPreset)}
      {isCustom && (
        <div
          className="ndd-preset-card ndd-preset-card--selected ndd-preset-card--custom"
          role="radio"
          aria-checked={true}
          tabIndex={0}
        >
          <div className="ndd-preset-card-header">
            <span className="ndd-preset-check" aria-hidden="true">✓</span>
            <span className="ndd-preset-label">Custom</span>
          </div>
          <span className="ndd-preset-summary">
            Based on {SCREEN_A_PRESETS.find(p => p.id === basePreset)?.label ?? 'Quick take'}
          </span>
        </div>
      )}
    </div>
  );
}
