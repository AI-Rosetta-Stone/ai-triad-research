// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2491 (PI UX t/2492): a chat title was the topic cut at 57 characters plus "...". The chat now keeps the FULL topic as its `title` and gets an AI short
// title (`short_title`, at most CHAT_TITLE_MAX_CHARS, no ellipsis) drafted once, right after creation, by the shared generator (draftShortTitle, t/2493) through
// the renderer's own AI path (api.generateText: on hosted the same anonymous spend and limit gates as every other call, no bypass).
// It never blocks creation and never fails it: on any failure `short_title` stays unset and the list shows the full topic, with a WARN. A drafted title
// is dropped when the chat already has a short title (a person renamed it meanwhile, or it was drafted already): 'human-edited' always wins.
import { draftShortTitle, type DraftedTitle } from '@lib/debate/debateTitle';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { api } from '@bridge';
import type { ChatSession } from '../types/chat';

/** The title cap (TL t/2491: "at most about 48 characters"). A topic this short or shorter is already a good title: no call is made. */
export const CHAT_TITLE_MAX_CHARS = 48;
const TITLE_TIMEOUT_MS = 60_000;
const TITLE_MAX_TOKENS = 1024;
const TITLE_TEMPERATURE = 0.2;

function warnTitle(chatId: string, operation: string, error: unknown, recovery: string): void {
  const e = error as Error;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'chat-store', level: 'warn',
    message: `${operation}: ${recovery} (chat ${chatId})`,
    error: { name: e?.name ?? 'Error', message: String(error), stack: e?.stack },
  });
  console.warn(`[ChatTitle] ${operation}: ${recovery}`, error);
}

/** A chat that already has a short title (any provenance) is never drafted again. */
export const hasShortTitle = (chat: Pick<ChatSession, 'short_title' | 'title_provenance'>): boolean =>
  Boolean(chat.short_title) || chat.title_provenance === 'human-edited';

/** The chat with the draft stored on it; null when there is nothing to store (a fallback is never stored: the list shows the full topic instead). */
export function withShortTitle<T extends Pick<ChatSession, 'short_title' | 'title_provenance' | 'title_model'>>(chat: T, drafted: DraftedTitle | null): T | null {
  if (!drafted || drafted.provenance !== 'ai-drafted' || hasShortTitle(chat)) return null;
  return { ...chat, short_title: drafted.title, title_provenance: 'ai-drafted', ...(drafted.model ? { title_model: drafted.model } : {}) };
}

/**
 * Draft the short title of a new chat from its topic and hand the stored result to `store`. `model` is the chat's own model: the call uses the backend's cheap
 * tier for it, like the debate title (t/1908). Never throws and never rejects.
 */
export async function runChatTitleDraft(chat: Pick<ChatSession, 'id' | 'topic' | 'title'>, model: string, store: (chatId: string, apply: (current: ChatSession) => ChatSession | null) => Promise<void>): Promise<void> {
  try {
    // Loaded here, not at the top: modelConfig imports the debate store (a load-time cycle risk, as in debateTitleRun.ts).
    const { getCritiqueModel } = await import('./useDebateStore/shared/modelConfig');
    const titleModel = model ? getCritiqueModel(model) : model;
    const drafted = await draftShortTitle({
      kind: 'chat',
      text: chat.topic,
      maxChars: CHAT_TITLE_MAX_CHARS,
      model: titleModel,
      generate: async (prompt: string) => {
        const r = await api.generateText(prompt, titleModel, TITLE_TIMEOUT_MS, TITLE_TEMPERATURE, { maxTokens: TITLE_MAX_TOKENS, purpose: 'chat title' });
        return { text: r.text, ...(r.servedModel ? { model: r.servedModel } : {}) };
      },
      warn: (operation, error, recovery) => warnTitle(chat.id, operation, error, recovery),
    });
    if (!drafted || drafted.provenance !== 'ai-drafted') return;
    await store(chat.id, (current) => withShortTitle(current, drafted));
  } catch (err) {
    // ADR-003: the record stays literally in the catch.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'chat-store', level: 'warn',
      message: `Chat title: non-critical, the chat keeps its full topic as its title (chat ${chat.id})`,
      error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
    });
    console.warn('[ChatTitle] Chat title: non-critical, the chat keeps its full topic as its title', err);
  }
}
