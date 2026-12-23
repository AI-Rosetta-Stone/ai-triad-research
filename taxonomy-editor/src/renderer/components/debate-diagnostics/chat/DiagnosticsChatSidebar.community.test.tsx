// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3054: a published community debate's diagnostics are another user's prompts; the chat sidebar must not offer to feed them to a model.
import { describe, it, expect } from 'vitest';
import { renderWithTopic as render } from '../../../topic/testing';
import type { DebateSession } from '../../../types/debate';
import { DiagnosticsChatSidebar } from './DiagnosticsChatSidebar';

const debate = (extra: object) => ({ id: 'd1', transcript: [], diagnostics: { entries: { e1: {} } }, ...extra }) as unknown as DebateSession;
const sidebar = (d: DebateSession) => render(<DiagnosticsChatSidebar debate={d} selectedEntry={null} currentTab="" onNavigate={() => {}} embedded />);

describe('DiagnosticsChatSidebar on community diagnostics (t/3054)', () => {
  it('renders nothing for a published community debate that carries diagnostics', () => {
    expect(sidebar(debate({ community_metadata: {} })).container.innerHTML).toBe('');
  });

  it('still renders for the viewer\'s own debate', () => {
    expect(sidebar(debate({})).container.innerHTML).not.toBe('');
  });
});
