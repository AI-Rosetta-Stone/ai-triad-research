// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import path from 'path';

import { resolveDataPath } from './fileIO.js';
import { assertSafeId } from '../../../lib/electron-shared/safeId.js';
import { createDebateFiles, writeHeldFile } from './debateFiles.js';

const CHATS_DIR = resolveDataPath('chats');
const files = createDebateFiles(CHATS_DIR); // t/3217

const TITLE_PROVENANCES: ReadonlySet<unknown> = new Set(['ai-drafted', 'human-edited', 'fallback']);

export interface ChatSessionSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  mode: string;
  pover: string;
  chat_model?: string;
  /** t/2537 (t/2491): AI-written short title; `title` stays the full topic. Absent on old chats. */
  short_title?: string;
  title_provenance?: 'ai-drafted' | 'human-edited' | 'fallback';
  title_model?: string;
}

function chatFilePath(id: string): string {
  assertSafeId(id, 'chat session id');
  return path.join(CHATS_DIR, `chat-${id}.json`);
}

export function listChatSessions(): ChatSessionSummary[] {
  const names = (files.list(CHATS_DIR) ?? []).filter(f => f.startsWith('chat-') && f.endsWith('.json'));
  const summaries: ChatSessionSummary[] = [];
  for (const f of names) {
    try {
      const raw = files.read(path.join(CHATS_DIR, f)).toString('utf-8');
      const data = JSON.parse(raw);
      summaries.push({
        id: data.id,
        title: data.title,
        created_at: data.created_at,
        updated_at: data.updated_at,
        mode: data.mode,
        pover: data.pover,
        ...(typeof data.chat_model === 'string' ? { chat_model: data.chat_model } : {}),
        ...(typeof data.short_title === 'string' ? { short_title: data.short_title } : {}),
        ...(TITLE_PROVENANCES.has(data.title_provenance) ? { title_provenance: data.title_provenance } : {}),
        ...(typeof data.title_model === 'string' ? { title_model: data.title_model } : {}),
      });
    } catch {
      /* telemetry — silent by design */
      // Skip corrupt files
    }
  }
  summaries.sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
  return summaries;
}

export function loadChatSession(id: string): unknown {
  const filePath = chatFilePath(id);
  if (!files.exists(filePath)) {
    throw new Error(`Chat session not found: ${id}`);
  }
  const raw = files.read(filePath).toString('utf-8');
  return JSON.parse(raw);
}

export function saveChatSession(session: unknown): void {
  const data = session as { id: string };
  const filePath = chatFilePath(data.id);
  writeHeldFile(files, filePath, JSON.stringify(session, null, 2) + '\n');
}

export function deleteChatSession(id: string): void {
  const filePath = chatFilePath(id);
  if (!files.exists(filePath)) {
    throw new Error(`Chat session not found: ${id}`);
  }
  files.remove(filePath);
}
