// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1581: the "data repo has updates" banner's state and actions, moved out of MainApp unchanged.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { pullDataTracked } from '../utils/syncApi';
import { errorPayload, type DataUpdateInfo } from './appHelpers';
import { noteUnsent } from '../utils/unsentEmbeddings';

type ChangedFile = { path: string; status: string };


export interface DataUpdates {
  dataUpdate: DataUpdateInfo | null;
  pulling: boolean;
  pullResult: string | null;
  /** An update that was applied with something left undone (t/3595). Stays until dismissed. */
  pullWarning: string | null;
  changedFiles: ChangedFile[] | null;
  showFiles: boolean;
  loadingFiles: boolean;
  handlePullUpdates: () => Promise<void>;
  handleShowFiles: () => Promise<void>;
  handleViewDiff: (filePath: string) => void;
  dismissUpdate: () => void;
}

/** Reload, then raise the existing embeddings-out-of-date banner for what the update left stale. */
async function reloadAfterPull(staleNodeIds: string[]): Promise<void> {
  await useTaxonomyStore.getState().loadAll(true);
  noteUnsent(staleNodeIds); // t/3720: retried after a restart too
  if (staleNodeIds.length > 0) useTaxonomyStore.setState({ embeddingsStale: true, staleEmbeddingNodeIds: staleNodeIds });
}

export function useDataUpdates(loading: boolean): DataUpdates {
  const [dataUpdate, setDataUpdate] = useState<DataUpdateInfo | null>(null);
  const [pulling, setPulling] = useState(false);
  const [pullResult, setPullResult] = useState<string | null>(null);
  const [pullWarning, setPullWarning] = useState<string | null>(null);
  const [changedFiles, setChangedFiles] = useState<ChangedFile[] | null>(null);
  const [showFiles, setShowFiles] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);

  // Check for data updates after initial load
  useEffect(() => {
    if (loading) return;
    api.checkDataUpdates()
      .then((status: unknown) => {
        const s = status as DataUpdateInfo;
        if (s.available) {
          setDataUpdate(s);
        }
      })
      .catch((err) => {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'app', level: 'warn', message: 'Data update check failed', error: errorPayload(err) });
      });
  }, [loading]);

  const handlePullUpdates = async () => {
    setPulling(true);
    setPullResult(null);
    setPullWarning(null);
    try {
      const result = await pullDataTracked(
        // staleNodeIds (t/3595): items whose search vector the update could not rebuild.
        () => api.pullDataUpdates() as Promise<{ success: boolean; message: string; warning?: string; staleNodeIds?: string[] }>,
      );
      if (result.success) {
        setPullResult(result.warning ? null : 'Updated successfully. Reloading...');
        setPullWarning(result.warning ?? null);
        setDataUpdate(null);
        // Reload taxonomy data with new data
        const stale = result.staleNodeIds ?? [];
        setTimeout(() => {
          void reloadAfterPull(stale);
          setPullResult(null);
        }, 1000);
      } else {
        setPullResult(`Update failed: ${result.message}`);
      }
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'app', level: 'error', message: 'data pull failed', error: errorPayload(err) });
      setPullResult(`Error: ${String(err)}`);
    } finally {
      setPulling(false);
    }
  };

  const handleShowFiles = async () => {
    if (showFiles) { setShowFiles(false); return; }
    setLoadingFiles(true);
    try {
      const files = await api.getChangedFiles();
      setChangedFiles(files);
      setShowFiles(true);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'app', level: 'error', message: 'failed to fetch changed files', error: errorPayload(err) });
    } finally {
      setLoadingFiles(false);
    }
  };

  const handleViewDiff = (filePath: string) => {
    void api.openDiffWindow(filePath);
  };

  const dismissUpdate = () => { setDataUpdate(null); setPullWarning(null); setShowFiles(false); setChangedFiles(null); };

  return { dataUpdate, pulling, pullResult, pullWarning, changedFiles, showFiles, loadingFiles, handlePullUpdates, handleShowFiles, handleViewDiff, dismissUpdate };
}
