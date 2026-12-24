// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '@lib/topic/browser';
import { topicKey, rememberTopicOpened } from './rememberedState';
import { bindDocumentTopic, resetDocumentTopicForTests } from './documentTopic';
import { saveInquiryDraft, takeInquiryDraft } from '../components/inquiry/inquiryDraft';

const open = (id: string) => {
  resetDocumentTopicForTests();
  bindDocumentTopic(id === BUILTIN_AI_CONTEXT.id ? BUILTIN_AI_CONTEXT : ({ ...BUILTIN_AI_CONTEXT, id } as TopicContext));
};

describe('remembered state per topic (t/3151)', () => {
  beforeEach(() => { localStorage.clear(); open(BUILTIN_AI_CONTEXT.id); });
  afterAll(() => open(BUILTIN_AI_CONTEXT.id));

  it('the AI topic keeps the plain key, so what was saved before is still there', () => {
    localStorage.setItem('aitriad.inquiry.pendingQuestion', JSON.stringify({ question: 'Saved before the update', savedAt: Date.now() }));
    expect(topicKey('search-history:nodes')).toBe('search-history:nodes');
    expect(takeInquiryDraft()).toBe('Saved before the update');
  });

  it('what is typed in one topic does not show in another, and returns on the way back', () => {
    saveInquiryDraft('An AI question');
    open('energy');
    expect(takeInquiryDraft()).toBeNull();
    open(BUILTIN_AI_CONTEXT.id);
    expect(takeInquiryDraft()).toBe('An AI question');
  });

  it('drops the caches of the sixth-oldest topic and leaves its typed text', () => {
    localStorage.setItem('taxonomy-editor-analysis-cache', 'ai-cache');
    localStorage.setItem('taxonomy-editor-topic-queue', 'ai-queue');
    rememberTopicOpened();
    for (const id of ['t1', 't2', 't3', 't4']) { open(id); rememberTopicOpened(); }
    expect(localStorage.getItem('taxonomy-editor-analysis-cache')).toBe('ai-cache');
    open('t5'); rememberTopicOpened();
    expect(localStorage.getItem('taxonomy-editor-analysis-cache')).toBeNull();
    expect(localStorage.getItem('taxonomy-editor-topic-queue')).toBe('ai-queue');
  });
});
