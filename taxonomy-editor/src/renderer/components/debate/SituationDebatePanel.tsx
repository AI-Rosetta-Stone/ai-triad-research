// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState, useMemo } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import './SituationDebatePanel.css';
import type { SituationNode } from '../../types/taxonomy';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTaxonomyStore, backendForModelWithFallback, MODELS_BY_BACKEND, type AIBackend } from '../../hooks/useTaxonomyStore';
import { ModelPicker } from '../shared/ModelPicker';
import { POVER_INFO, DEBATE_AUDIENCES } from '../../types/debate';
import type { SpeakerId, DebateAudience } from '../../types/debate';
import { AI_POVERS } from '@lib/debate/types';
import { DEBATE_PROTOCOLS } from '../../data/debateProtocols';
import { api } from '@bridge';
import { subscribeToSituationDebateStart } from './waitForSituationDebateStart';
import { PRESET_DEFAULTS } from './NewDebateDialog';
import { useAnonDebatesOff } from '../../hooks/useAnonDebatesOff'; // t/968
import { AnonStartRefusal } from './NewDebateAnon';

type DebatePacing = 'tight' | 'moderate' | 'thorough';

// t/3928 (PI decision, t/3882#4): situation pacing maps to the SAME per-phase round bounds
// as the normal debate presets — TIGHT=Quick, MODERATE=Deep, THOROUGH=Socratic's bounds —
// reusing the constants (not copying the numbers) so the two paths can't drift apart.
const PACING_TO_PRESET: Record<DebatePacing, 'quick' | 'deep' | 'socratic'> = {
  tight: 'quick',
  moderate: 'deep',
  thorough: 'socratic',
};

function phaseBoundsForPacing(pacing: DebatePacing) {
  const p = PRESET_DEFAULTS[PACING_TO_PRESET[pacing]];
  return {
    maxConfrontationRounds: p.confrontationRounds,
    maxArgumentationRounds: p.argumentationRounds,
    maxConcludingRounds: p.concludingRounds,
  };
}

function totalRounds(pacing: DebatePacing): number {
  const p = PRESET_DEFAULTS[PACING_TO_PRESET[pacing]];
  return p.confrontationRounds + p.argumentationRounds + p.concludingRounds;
}

const PACING_PRESETS: { id: DebatePacing; label: string; desc: string }[] = [
  { id: 'tight', label: 'Tight', desc: `${totalRounds('tight')} rounds, focused exchanges.` },
  { id: 'moderate', label: 'Moderate', desc: `${totalRounds('moderate')} rounds, balanced depth.` },
  { id: 'thorough', label: 'Thorough', desc: `${totalRounds('thorough')} rounds, deep dive, longer exploration.` },
];

interface SituationDebatePanelProps {
  node: SituationNode;
}

export function SituationDebatePanel({ node }: SituationDebatePanelProps) {
  const createSituationDebate = useDebateStore(s => s.createSituationDebate);
  const { geminiModel, setActiveTab } = useTaxonomyStore();
  const anonDebatesOff = useAnonDebatesOff(); // t/968: same rule as the New debate dialog (t/961)

  const availableModels = useMemo(() =>
    Object.entries(MODELS_BY_BACKEND).flatMap(([backend, models]) =>
      models.map(m => ({ ...m, label: `${m.label} (${backend})` }))
    ), []);

  // Configuration state
  const [selected, setSelected] = useState<Set<SpeakerId>>(new Set(AI_POVERS));
  const [userIsPover, setUserIsPover] = useState(false);
  const [useCustomModel, setUseCustomModel] = useState(false);
  const [customFamily, setCustomFamily] = useState<AIBackend>(() => backendForModelWithFallback(geminiModel));
  const [customModel, setCustomModel] = useState(geminiModel);
  const [protocolId, setProtocolId] = useState('structured');
  const [pacing, setPacing] = useState<DebatePacing>('moderate');
  const [temperature, setTemperature] = useState(0.7);
  const [audience, setAudience] = useState<DebateAudience>('policymakers');
  // t/3783: always on — matches NewDebateDialog's unconditional useAdaptiveStaging
  // default; there's no meaningful "pacing without adaptive staging" state to offer.
  const useAdaptiveStaging = true;
  const [launching, setLaunching] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const toggle = (id: SpeakerId) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const canStart = selected.size >= 2;

  const handleLaunch = () => {
    if (!canStart || launching) return;
    setLaunching(true);
    setLaunchError(null);

    const povers = Array.from(selected);
    if (userIsPover && !povers.includes('user')) povers.push('user');
    const effectiveModel = useCustomModel ? customModel : undefined;

    // t/3749: setActiveTab alone only lands on the Debate tab's summary card
    // (a manual "Open in Window" button) — open the popout directly, mirroring
    // NewDebateDialog's working path, so Start actually takes the user somewhere.
    const openAndNavigate = async (id: string) => {
      try {
        const result = await api.openDebateWindow(id);
        if (result && 'atCap' in result && result.atCap) {
          setLaunchError('Close a debate window — max 5 open — then open this one from the Debates list.');
        }
      } catch (openErr) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'situation-debate',
          level: 'warn',
          debate_id: id,
          message: 'Failed to open debate popout window after situation debate launch',
          error: { name: (openErr as Error).name ?? 'Error', message: String(openErr), stack: (openErr as Error).stack },
        });
        setLaunchError('Debate created but the window failed to open — find it in the Debates list.');
      }
      setActiveTab('debate');
      setLaunching(false);
    };

    // t/3752: navigate as soon as the debate record exists (fires inside
    // createSituationDebate's createDebate() call) instead of blocking on the
    // full watch-only opening round (enterClarificationOrBegin, t/3629 — don't touch).
    const unsubscribe = subscribeToSituationDebateStart(node.id, (id) => {
      unsubscribe();
      void openAndNavigate(id);
    });

    // t/3783: config is threaded into createSituationDebate so adaptive_staging
    // (and the rest) exist at creation time, not patched onto activeDebate
    // afterward — a post-creation mutate-then-save was silently discarded by
    // clarificationSlice's concurrent `set({ activeDebate: { ...fresh } })`
    // replacements during the opening/clarification pipeline (TL diagnosis, t/3783#4).
    createSituationDebate(node.id, { effectiveModel, pacing, useAdaptiveStaging, temperature, audience, protocolId, phaseBoundsOverride: phaseBoundsForPacing(pacing) })
      .then(() => {
        setLaunching(false);
      })
      .catch((err) => {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'situation-debate', level: 'error', message: 'debate launch failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
        setLaunchError(err instanceof Error ? err.message : 'Failed to start debate. Please try again.');
        setLaunching(false);
      })
      .finally(() => {
        unsubscribe();
      });
  };

  return (
    <div className="sit-debate-panel" data-node-id={node.id}>
      <div className="sit-debate-header">
        <div className="sit-debate-title">
          <span className="sit-debate-title-text">Situation Debate</span>
          <span className="sit-debate-title-sub">{node.name}</span>
        </div>
        <div className="sit-debate-pov-select">
          {AI_POVERS.map(id => {
            const info = POVER_INFO[id];
            return (
              <label key={id} className={`sit-debate-pov-opt${selected.has(id) ? ' active' : ''}`} title={info.desc}>
                <input type="checkbox" checked={selected.has(id)} onChange={() => toggle(id)} disabled={id === 'user' && anonDebatesOff} />
                <span className="sit-debate-pov-glyph" style={{ color: info.color }}>{info.glyph}</span>
                <span className="sit-debate-pov-label">{info.label}</span>
              </label>
            );
          })}
          {POVER_INFO['user'] && (
            <label className="sit-debate-pov-user-opt">
              <input type="checkbox" checked={userIsPover} onChange={(e) => setUserIsPover(e.target.checked)} disabled={anonDebatesOff} />
              <span className="sit-debate-pov-label">User (your input)</span>
            </label>
          )}
        </div>
      </div>

      <div className="sit-debate-form">
        {/* Format */}
        <label className="sit-debate-label">Format</label>
        <div className="sit-debate-format-row">
          {DEBATE_PROTOCOLS.map(p => (
            <label key={p.id} className={`sit-debate-format-opt${protocolId === p.id ? ' active' : ''}`}>
              <input type="radio" name="sit-protocol" value={p.id} checked={protocolId === protocolId} onChange={() => setProtocolId(p.id)} />
              <span>{p.label}</span>
            </label>
          ))}
        </div>

        {/* Pacing */}
        <label className="sit-debate-label">Pacing</label>
        <div className="sit-debate-pacing-row">
          {PACING_PRESETS.map(p => (
            <label key={p.id} className={`sit-debate-pacing-opt${pacing === p.id ? ' active' : ''}`} title={p.desc}>
              <input type="radio" name="sit-pacing" value={p.id} checked={pacing === p.id} onChange={() => setPacing(p.id)} />
              <span>{p.label}</span>
            </label>
          ))}
        </div>

        {/* Model */}
        <label className="sit-debate-label">Model</label>
        <div className="sit-debate-model">
          <label className="sit-debate-model-toggle">
            <input type="checkbox" checked={useCustomModel} onChange={(e) => setUseCustomModel(e.target.checked)} />
            Custom model
          </label>
          {useCustomModel ? (
            <ModelPicker
              idPrefix="situation-debate"
              family={customFamily}
              model={customModel}
              onFamilyChange={setCustomFamily}
              onModelChange={setCustomModel}
              defaultModelId={geminiModel}
              temperature={{
                value: temperature,
                onChange: setTemperature,
                hint: '0 = deterministic, 2 = most varied. Default 0.8.',
              }}
            />
          ) : (
            <span className="sit-debate-model-current">{geminiModel}</span>
          )}
        </div>

        {/* Advanced */}
        <button className="sit-debate-advanced-toggle" onClick={() => setShowAdvanced(!showAdvanced)}>
          {showAdvanced ? 'Hide advanced ▲' : 'Advanced ▼'}
        </button>

        {showAdvanced && (
          <div className="sit-debate-advanced">
            <label className="sit-debate-label">Audience</label>
            <select className="sit-debate-audience-select" value={audience} onChange={(e) => setAudience(e.target.value as DebateAudience)}>
              {DEBATE_AUDIENCES.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
          </div>
        )}

        {/* Launch */}
        <button
          className="btn btn-primary sit-debate-launch"
          disabled={!canStart || launching || anonDebatesOff}
          onClick={handleLaunch}
        >
          {launching ? 'Starting...' : 'Start Situation Debate'}
        </button>

        {anonDebatesOff && <AnonStartRefusal refusal={{ kind: 'debates_disabled' }} />}

        {launchError && (<div role="alert" className="sit-debate-error">
            <strong>Error</strong>: {launchError}
          </div>
        )}
      </div>
    </div>
  );
}


