// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1581: the screens and banners MainApp (App.tsx) renders, moved out unchanged so MainApp only chooses between them.

import type { ReactNode } from 'react';
import { useTopic } from '../topic/TopicProvider';
import { FirstRunDialog } from '../components/settings/FirstRunDialog';
import { DeploymentErrorScreen } from '../components/shared/DeploymentErrorScreen';
import { StartupProgressScreen } from '../components/shared/StartupProgressScreen';
import { downloadTitle, fileStatusBadge, loadingPercent, plural, pullResultTitle, pullSucceeded, updateSummary, updateTooltip } from './appHelpers';
import type { DataUpdates } from './useDataUpdates';
import type { FirstRun } from './useFirstRun';

/** The screen shown while the first-run state is on: the web copy's progress or the deployment error, else the first-run dialog. */
export function FirstRunGate({ firstRun }: { firstRun: FirstRun }): ReactNode {
  const { dataRoot, copyStatus, handleFirstRunComplete, handleFirstRunSkip } = firstRun;
  // Container mode with configured data root = deployment error, not first run
  const isWeb = import.meta.env.VITE_TARGET === 'web';
  if (!(isWeb && dataRoot)) return <FirstRunDialog dataRoot={dataRoot} onComplete={handleFirstRunComplete} onSkip={handleFirstRunSkip} />;
  // Show progress screen while copy is running, error screen only after copy completes
  if (copyStatus && copyStatus.state !== 'complete' && copyStatus.state !== 'unknown') {
    return <StartupProgressScreen status={copyStatus} />;
  }
  return <DeploymentErrorScreen dataRoot={dataRoot} />;
}

/** The full-screen loading bar, shown until the first perspective has loaded. */
export function LoadingScreen({ progress }: { progress: { completed: unknown[]; total: number } }) {
  const firstCamp = useTopic().camps[0]?.label;
  const { completed, total } = progress;
  const pct = loadingPercent(completed.length, total);
  return (
    <div className="loading" role="status">
      <div className="loading-title">Loading {firstCamp} Perspective...</div>
      {total > 0 && (
        <>
          <div className="loading-bar-track">
            <div
              className="loading-bar-fill"
              // eslint-disable-next-line local/no-inline-style -- width reflects loading progress percentage
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="loading-detail">
            {completed.length < 1 ? 'Loading...' : 'Initializing...'}
          </div>
        </>
      )}
    </div>
  );
}

/** Background loading indicator for the remaining perspectives. */
export function BackgroundLoadingBanner({ progress }: { progress: { completed: unknown[]; total: number } }) {
  return (
    <div className="background-loading-banner">
      <div className="background-loading-bar" />
      <span className="background-loading-text">
        Loading remaining Perspectives... ({progress.completed.length} of {progress.total})
      </span>
    </div>
  );
}

function ChangedFilesList({ files, onViewDiff }: { files: { path: string; status: string }[]; onViewDiff: (path: string) => void }) {
  return (
    <div className="data-update-files">
      <div className="app-files-count">
        {files.length} file{plural(files.length)} changed:
      </div>
      <div className="app-files-scroll">
        {files.map(f => (
          <div key={f.path} className="data-update-file-row">
            <span className={`data-update-file-status data-update-file-status-${f.status}`}>
              {fileStatusBadge(f.status)}
            </span>
            <span className="data-update-file-path">{f.path}</span>
            <button
              className="data-update-file-diff-btn"
              onClick={() => onViewDiff(f.path)}
              title={`View changes in ${f.path}`}
            >
              View Diff
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** An applied update that left something undone (t/3595). It stays until dismissed. */
function DataUpdateWarning({ warning, onDismiss }: { warning: string; onDismiss: () => void }) {
  return (
    <div className="data-update-banner">
      <span className="data-update-result warning" role="alert" title={warning}>{warning}</span>
      <button className="data-update-dismiss" onClick={onDismiss} aria-label="Dismiss this warning">&times;</button>
    </div>
  );
}

/** The "new commits on the data repository" banner with its Show Files, Download and dismiss actions. */
export function DataUpdateBanner({ updates }: { updates: DataUpdates }) {
  const { dataUpdate, pulling, pullResult, pullWarning, changedFiles, showFiles, loadingFiles, handlePullUpdates, handleShowFiles, handleViewDiff, dismissUpdate } = updates;
  // The update is already applied, so the "updates available" line and its buttons go; only the warning stays.
  if (pullWarning) return <DataUpdateWarning warning={pullWarning} onDismiss={dismissUpdate} />;
  if (!dataUpdate) return null;
  return (
    <div
      className="data-update-banner"
      title="The taxonomy data is hosted in a public GitHub repository. This banner appears when new commits are available that your local copy doesn't have yet."
    >
      <span className="data-update-text" title={updateTooltip(dataUpdate)}>
        {updateSummary(dataUpdate)}
      </span>
      <button
        className="btn btn-sm data-update-btn"
        onClick={handleShowFiles}
        disabled={loadingFiles}
        title="Show which files have been changed in the available updates"
      >
        {loadingFiles ? 'Loading...' : showFiles ? 'Hide Files' : 'Show Files'}
      </button>
      <button
        className="btn btn-sm data-update-btn"
        onClick={handlePullUpdates}
        disabled={pulling}
        title={downloadTitle(pulling)}
      >
        {pulling ? 'Updating...' : 'Download'}
      </button>
      <button
        className="data-update-dismiss"
        onClick={dismissUpdate}
        title="Dismiss this notification. Updates will be checked again next time the app loads."
      >
        &times;
      </button>
      {pullResult && (
        <span
          className={`data-update-result ${pullSucceeded(pullResult) ? 'success' : 'error'}`}
          title={pullResultTitle(pullResult)}
        >
          {pullResult}
        </span>
      )}
      {showFiles && changedFiles && <ChangedFilesList files={changedFiles} onViewDiff={handleViewDiff} />}
    </div>
  );
}
