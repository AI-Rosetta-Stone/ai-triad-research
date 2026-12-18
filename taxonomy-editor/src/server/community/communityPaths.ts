// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2446: moved verbatim from community.ts (split by concern; community.ts re-exports the public names).

import { resolveDataPath } from '../config.js';


// ── Paths ──

export function communityChatsDir(): string { return resolveDataPath('community/chats'); }
export function communityDebatesDir(): string { return resolveDataPath('community/debates'); }
export function communityOpedsDir(): string { return resolveDataPath('community/opeds'); }
export function communityInquiriesDir(): string { return resolveDataPath('community/inquiries'); }
export function submissionsDir(): string { return resolveDataPath('community/_submissions'); }
export function removalsDir(): string { return resolveDataPath('community/_removals'); }
export function editsDir(): string { return resolveDataPath('community/_edits'); }
