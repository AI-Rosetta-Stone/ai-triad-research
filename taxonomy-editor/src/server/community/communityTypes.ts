// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2446: moved verbatim from community.ts (split by concern; community.ts re-exports the public names).



/** Community type union used by the reader/copy/removal surface (plural, matches published dir names). */
export type CommunityType = 'chats' | 'debates' | 'opeds' | 'inquiries';

// ── Submissions ──

export interface Submission {
  id: string;
  type: 'chat' | 'debate' | 'oped' | 'inquiry';
  originalId: string;
  submittedBy: string;
  submittedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  note?: string;
  rejectionReason?: string;
  /** t/3052: set only when the publisher acknowledged that this debate's diagnostics become public. */
  publishDiagnosticsAck?: true;
  data: unknown;
}
