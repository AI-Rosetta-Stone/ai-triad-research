// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3558 (t/3566): after a save refused because files changed on disk, "Reload and keep my edits", and what the reload
// found. Design's words (t/3558#3). The names stay until the person saves or discards: no timer.

import { useEffect, useState } from 'react';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useDiskReloadStore, type DiskNotice } from '../../hooks/useTaxonomyStore/slices/diskReload';

function noticeText({ error, names }: DiskNotice): string {
  const changed = names.length > 0 ? `⚠ These also changed on disk: ${names.join(', ')}. Saving replaces those changes with yours.` : '';
  if (error) return `Couldn't reload the files. Your edits are still here. ${error}${changed ? ` ${changed}` : ''}`;
  return changed ? `⚠ Reloaded. ${changed.slice(2)}` : 'Reloaded. Your edits are kept but not saved yet. Press Save.';
}

/** Saving would replace someone else's change: that warning reads in the main text colour, not as a quiet note. */
function noticeClass({ error, names }: DiskNotice): string {
  if (error !== null) return 'save-bar-resync-error';
  return names.length > 0 ? 'save-bar-resync-note save-bar-disk-warning' : 'save-bar-resync-note';
}

export function DiskReloadControls() {
  const saveError = useTaxonomyStore(s => s.saveError);
  const unsaved = useTaxonomyStore(s => s.dirty.size > 0);
  const refusedText = useDiskReloadStore(s => s.refusedText);
  const notice = useDiskReloadStore(s => s.notice);
  const [reloading, setReloading] = useState(false);

  // Saved or discarded: nothing left for the notice to be about.
  useEffect(() => { if (!unsaved && notice) useDiskReloadStore.setState({ notice: null }); }, [unsaved, notice]);

  const onReload = async () => {
    setReloading(true);
    try {
      const report = await useTaxonomyStore.getState().reloadKeepingEdits();
      if (report.ok) {
        useDiskReloadStore.setState({ refusedText: null });
        useTaxonomyStore.getState().dismissSaveError();
      }
      useDiskReloadStore.setState({ notice: { error: report.ok ? null : report.error ?? '', names: report.names } });
    } finally {
      setReloading(false);
    }
  };

  const offer = !!saveError && saveError === refusedText;
  if (!offer && !notice) return null;
  return (
    <span className="save-bar-disk-reload">
      {offer && (
        <button type="button" className="btn btn-primary" onClick={() => void onReload()} disabled={reloading}>
          Reload and keep my edits
        </button>
      )}
      {notice && <span role="status" className={noticeClass(notice)}>{noticeText(notice)}</span>}
    </span>
  );
}
