// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2370: 'chat' group catalog entries, moved verbatim out of promptCatalog.ts (split by PromptGroup).
import { chatContinuationPrompt, chatOpeningPrompt, chatSystemPrompt } from '../prompts/chat';
import type { PromptCatalogEntry } from './promptCatalog';

export const CHAT_CATALOG_ENTRIES: PromptCatalogEntry[] = [

  // === Chat ===
  {
    id: 'chat-system',
    title: 'Chat: System Prompt',
    description: 'System prompt for 1-on-1 chat with a POV character. Sets personality, mode (brainstorm/inform/decide), and taxonomy context.',
    source: 'prompts/chat.ts',
    template: chatSystemPrompt('{pover_label}', '{pov}', '{personality}', 'brainstorm', '{topic}', '{taxonomy_context}'),
    group: 'chat',
    purpose: 'Fires when starting a new chat session. Configures the POV character with their personality, taxonomy context, conversation mode instructions, and JSON response format with taxonomy_refs.',
    applicableDataSources: ['taxonomyNodes', 'situationNodes'],
  },
  {
    id: 'chat-opening',
    title: 'Chat: Opening Message',
    description: 'Generates the POV character\'s opening message, customized by conversation mode.',
    source: 'prompts/chat.ts',
    template: chatOpeningPrompt('brainstorm', '{topic}'),
    group: 'chat',
    purpose: 'Fires for the first message in a chat. Brainstorm mode offers angles/questions, inform mode gives structured introduction, decide mode asks clarifying questions about constraints and priorities.',
    applicableDataSources: [],
  },
  {
    id: 'chat-continuation',
    title: 'Chat: Continuation',
    description: 'Wraps the user\'s message with prior transcript context and claim consistency tracking.',
    source: 'prompts/chat.ts',
    template: chatContinuationPrompt('{user_message}', '{prior_transcript}'),
    group: 'chat',
    purpose: 'Fires for each subsequent user message. Includes prior claims to prevent silent contradictions — the character must acknowledge position changes explicitly.',
    applicableDataSources: ['commitments'],
  },
];
