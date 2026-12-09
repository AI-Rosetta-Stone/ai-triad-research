// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1708: the state of the Featured debates picker: what is loaded, what is ticked, the search text, and Save. The rules are in featuredEditorLogic.ts.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { FeaturedRow } from './homeFeatured';
import { readFeaturedConfig, saveFeaturedIds, type ConfigSnapshot } from './featuredConfigApi';
import { buildEditorModel, canSave, filterRows, orderedSelection, FEATURED_MAX, type EditorModel, type EditorRow } from './featuredEditorLogic';

type Load = { state: 'loading' } | { state: 'error' } | { state: 'ready'; model: EditorModel; opened: ConfigSnapshot };

export interface FeaturedEditorState {
  state: Load['state'];
  model: EditorModel | null;
  visible: EditorRow[];
  listed: number;
  shown: number;
  hasMissing: boolean;
  selected: ReadonlySet<string>;
  query: string;
  setQuery: (q: string) => void;
  saving: boolean;
  error: string;
  saveEnabled: boolean;
  toggle: (id: string) => void;
  retry: () => void;
  save: () => Promise<void>;
}

export function useFeaturedEditor(onSaved: () => void): FeaturedEditorState {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const fetchAll = useCallback(async () => {
    setLoad({ state: 'loading' });
    try {
      const [rows, opened] = await Promise.all([api.listCommunityDebates(), readFeaturedConfig()]);
      const model = buildEditorModel(Array.isArray(rows) ? (rows as FeaturedRow[]) : [], opened.featuredDebateIds);
      setSelected(new Set(model.initial));
      setLoad({ state: 'ready', model, opened });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'home-featured-editor', level: 'error', message: 'Featured debates editor: loading the debates or the config failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      setLoad({ state: 'error' });
    }
  }, []);
  useEffect(() => { void fetchAll(); }, [fetchAll]);

  const ready = load.state === 'ready' ? load : null;
  const model = ready?.model ?? null;
  const visible = useMemo(() => (model ? filterRows(model.rows, query) : []), [model, query]);
  const picked = model ? orderedSelection(model.rows, selected) : [];
  const saveEnabled = !!model && !saving && canSave(model, picked);

  const toggle = (id: string) => {
    setError('');
    setSelected((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else if (next.size < FEATURED_MAX) next.add(id); return next; });
  };

  const save = async () => {
    if (!ready || !saveEnabled) return;
    setSaving(true);
    setError('');
    const outcome = await saveFeaturedIds(picked, ready.opened);
    setSaving(false);
    if (outcome.ok) onSaved(); else setError(outcome.message);
  };

  return {
    state: load.state, model, visible,
    listed: model ? model.rows.filter((r) => !r.missing).length : 0,
    shown: visible.filter((r) => !r.missing).length,
    hasMissing: !!model?.rows.some((r) => r.missing),
    selected, query, setQuery, saving, error, saveEnabled, toggle, retry: () => { void fetchAll(); }, save,
  };
}
