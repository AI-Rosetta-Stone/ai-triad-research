// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach } from 'vitest';
import { saveInquiryDraft, takeInquiryDraft } from './inquiryDraft';

describe('inquiryDraft (t/1187)', () => {
  beforeEach(() => localStorage.clear());

  it('hands a parked question back once', () => {
    saveInquiryDraft('q?', 1000);
    expect(takeInquiryDraft(1000)).toBe('q?');
    expect(takeInquiryDraft(1000)).toBeNull();
  });
  it('drops a draft older than an hour', () => {
    saveInquiryDraft('old', 0);
    expect(takeInquiryDraft(60 * 60 * 1000 + 1)).toBeNull();
  });
  it('keeps a draft just under an hour', () => {
    saveInquiryDraft('fresh', 0);
    expect(takeInquiryDraft(60 * 60 * 1000)).toBe('fresh');
  });
  it('treats unreadable or blank storage as none', () => {
    localStorage.setItem('aitriad.inquiry.pendingQuestion', '{bad');
    expect(takeInquiryDraft()).toBeNull();
    saveInquiryDraft('   ');
    expect(takeInquiryDraft()).toBeNull();
  });
});
