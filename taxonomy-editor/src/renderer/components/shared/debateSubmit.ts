// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3055 (D-262): every debate submit asks here first, so each caller shows the same disclosure and sends the acknowledgement the same way.
// A store, not a component prop, because one caller (the location bar's publisher) is not a React component. <DebateSubmitDialogHost> draws it.

import { create } from 'zustand';
import { DIAGNOSTICS_TOO_LARGE, type SubmitResult } from '../../bridge/submitTypes';

export interface DebateSubmitRequest {
  /** The debate's title, shown in the dialog. */
  title: string;
  /** The admin flag. Ignored in the desktop app, whose submission always goes to the review queue (see `askDebateSubmit`). */
  isAdmin: boolean;
  /** False leaves the diagnostics group out: there is nothing to publish. */
  hasDiagnostics: boolean;
}

/** What the person chose. `publishDiagnosticsAck` is present only when the box was ticked (t/3051#8.F: the server takes nothing but `true`). */
export interface DebateSubmitChoice {
  note?: string;
  publishDiagnosticsAck?: true;
}

interface State {
  pending: (DebateSubmitRequest & { resolve: (choice: DebateSubmitChoice | null) => void }) | null;
}

export const useDebateSubmitStore = create<State>(() => ({ pending: null }));

/** One rule for every caller (Design, #8440): only a web admin's submission is published at once. */
function isWebAdmin(adminFlag: boolean): boolean {
  return adminFlag && !(typeof window !== 'undefined' && 'electronAPI' in window);
}

/** The line a caller shows in place of its usual success line, or null to keep the usual one (Design t/3055#3, #7). */
export function diagnosticsNotice(status: SubmitResult['diagnostics_status'], choice: DebateSubmitChoice, adminFlag: boolean): string | null {
  const admin = isWebAdmin(adminFlag);
  if (status === 'over_cap') return admin ? 'Published to the community without diagnostics: they were too large.' : DIAGNOSTICS_TOO_LARGE;
  if (status === 'not_published' && choice.publishDiagnosticsAck) return admin ? 'Published to the community without diagnostics.' : 'Submitted without diagnostics.';
  return null;
}

/** Opens the dialog and answers the choice, or null when the person cancels. A second request cancels the first. */
export function askDebateSubmit(request: DebateSubmitRequest): Promise<DebateSubmitChoice | null> {
  useDebateSubmitStore.getState().pending?.resolve(null);
  const isAdmin = isWebAdmin(request.isAdmin);
  return new Promise(resolve => {
    useDebateSubmitStore.setState({
      pending: { ...request, isAdmin, resolve: (choice) => { useDebateSubmitStore.setState({ pending: null }); resolve(choice); } },
    });
  });
}

/** True when the debate holds diagnostics that publishing would add. */
export function hasDebateDiagnostics(debate: unknown): boolean {
  const entries = (debate as { diagnostics?: { entries?: object } } | null | undefined)?.diagnostics?.entries;
  return !!entries && Object.keys(entries).length > 0;
}
