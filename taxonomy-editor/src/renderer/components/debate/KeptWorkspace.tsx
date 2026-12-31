// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3929: a phone and a wide screen show the open debate in different panes. Rendering the workspace
// in each pane rebuilt it when the width crossed over, losing whatever had been typed. Here it is
// rendered once, into an element of its own, and whichever pane is showing adopts that element.

import { createContext, useCallback, useContext, useState, type ComponentProps, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DebateWorkspace } from '../debate-workspace';
import './KeptWorkspace.css';

const Host = createContext<HTMLElement | null>(null);

/** Whether either width would show the workspace: the same rule for both, so crossing keeps it. */
export function keptDebateId({ toolbarPanel, isPhone, listCollapsed, lastOpenedVariant, selectedCommunityDebate, activeDebate }: {
  toolbarPanel: string | null;
  isPhone: boolean;
  listCollapsed: boolean;
  lastOpenedVariant: 'my' | 'community';
  selectedCommunityDebate: object | null;
  activeDebate: { id: string } | null;
}): string | undefined {
  const hidden = !!toolbarPanel || (!isPhone && listCollapsed) || (lastOpenedVariant === 'community' && !!selectedCommunityDebate);
  return hidden ? undefined : activeDebate?.id;
}

export function KeptWorkspace({ debateId, children, ...props }: ComponentProps<typeof DebateWorkspace> & {
  /** The debate to keep a workspace for; undefined when neither pane would show one. */
  debateId: string | undefined;
  children: ReactNode;
}) {
  const [host] = useState(() => Object.assign(document.createElement('div'), { className: 'debate-workspace-host' }));
  return (
    <Host.Provider value={host}>
      {children}
      {/* Keyed by debate, so another debate never inherits this one's typed text. */}
      {debateId !== undefined && createPortal(<DebateWorkspace {...props} />, host, debateId)}
    </Host.Provider>
  );
}

/** Where a pane shows the kept workspace. */
export function WorkspaceSlot() {
  const host = useContext(Host);
  const adopt = useCallback((slot: HTMLDivElement | null) => { if (slot && host) slot.appendChild(host); }, [host]);
  return <div ref={adopt} className="debate-workspace-slot" />;
}
