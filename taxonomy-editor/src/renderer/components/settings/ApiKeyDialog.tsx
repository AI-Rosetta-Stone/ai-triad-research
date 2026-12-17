// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState } from 'react';
import './ApiKeyDialog.css';
import { api } from '@bridge';
import { DocLink } from '../shared/TheoryLink'; // t/2479: one doc-link style
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDialog } from '../shared/useDialog'; // t/4909

interface ApiKeyDialogProps {
  onClose: () => void;
}

export function ApiKeyDialog({ onClose }: ApiKeyDialogProps) {
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // t/4909: the overlay click here has no `!saving` guard today (unlike ChatBulkDeleteDialog's
  // destructive confirm) — mirroring that, Esc stays enabled too, for the same behavior either way.
  const { dialogRef, titleId } = useDialog({ onCancel: onClose });

  const handleSave = async () => {
    if (!key.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await api.setApiKey(key.trim());
      onClose();
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'api-key-dialog',
        level: 'warn',
        message: 'failed to save API key',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div ref={dialogRef} className="dialog" role="dialog" aria-modal aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <h3 id={titleId}>Configure API Key</h3>
        <p>
          Semantic search uses the Gemini gemini-embedding-001 model.
          Enter your Google Gemini API key below. Your key is stored securely — how it&apos;s
          protected depends on how you&apos;re running the app; see{' '}
          <DocLink docPath="docs/security/api-key-protection.md" text="how is my API key protected?" className="api-key-dialog-protection-link" />
        </p>
        <div className="form-group">
          <label>API Key</label>
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="AIza..."
            autoFocus
          />
        </div>
        {error && <div className="error-text api-key-dialog-error">{error}</div>}
        <div className="dialog-actions">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-primary"
            onClick={handleSave}
            disabled={!key.trim() || saving}
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
