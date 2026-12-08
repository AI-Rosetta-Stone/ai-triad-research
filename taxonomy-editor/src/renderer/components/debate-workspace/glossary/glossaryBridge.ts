// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: the four glossary bridge methods (Rosetta Stone t/1531#2). INTERFACE-FIRST: until the methods are in
// `bridge/types.ts` the renderer reaches them through this structural type; `glossaryBridge()` returns null when the
// running bridge does not have them yet (the glossary then simply does not show). When t/1531 lands, replace the
// interface with `Pick<BridgeApi, ...>` and import `api` directly.

import { api } from '@bridge';
import type { DebateGlossary } from './types';

export interface SimilarEntity { ref: string; name: string; type: string; description: string; score: number }

export interface GlossaryBridgeError extends Error { status?: number; field?: string }

export interface GlossaryBridge {
  loadDebateGlossary(debateId: string, opts?: { community?: boolean }): Promise<{ admin: DebateGlossary | null; version: number }>;
  saveDebateGlossary(debateId: string, glossary: DebateGlossary, baseVersion: number): Promise<{ newVersion: number }>;
  draftGlossaryDefinition(debateId: string, req: { term: string; turns?: number[] }): Promise<{ definition: string; source_turns: number[]; model?: string; prompt_version?: string }>;
  findSimilarEntities(query: string): Promise<SimilarEntity[]>;
}

export function glossaryBridge(): GlossaryBridge | null {
  const b = api as unknown as Partial<GlossaryBridge>;
  if (typeof b.loadDebateGlossary !== 'function' || typeof b.saveDebateGlossary !== 'function'
    || typeof b.draftGlossaryDefinition !== 'function' || typeof b.findSimilarEntities !== 'function') return null;
  return b as GlossaryBridge;
}
