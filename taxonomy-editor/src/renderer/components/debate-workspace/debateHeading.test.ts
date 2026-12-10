// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1857 (Design docs/ux/debate-generated-title.md §2-§4): when the generated heading applies, the chip, and the Source link's host.
import { describe, it, expect, vi } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
import { generatedHeading, sourceLink } from './debateHeading';

describe('generatedHeading', () => {
  it('ai-drafted: title, description and the chip with the model named in its title', () => {
    expect(generatedHeading({ title: ' A title ', description: 'One. Two.', title_provenance: 'ai-drafted', title_model: 'gemini-x' }))
      .toEqual({ title: 'A title', description: 'One. Two.', aiDrafted: true, chipTitle: 'Title and description drafted by gemini-x; not yet reviewed' });
  });
  it('ai-drafted with no model: the chip title names an AI', () => {
    expect(generatedHeading({ title: 'T', title_provenance: 'ai-drafted' })?.chipTitle).toBe('Title and description drafted by an AI; not yet reviewed');
  });
  it('human-edited shows the title and description with no chip', () => {
    expect(generatedHeading({ title: 'T', description: 'D', title_provenance: 'human-edited', title_model: 'm' })).toMatchObject({ title: 'T', description: 'D', aiDrafted: false, chipTitle: null });
  });
  it('fallback, no title, an empty title and a non-string title are today\'s heading (null)', () => {
    expect(generatedHeading({ title: 'T', description: 'D', title_provenance: 'fallback' })).toBeNull();
    expect(generatedHeading({ final: 'https://x.y/z' })).toBeNull();
    expect(generatedHeading({ title: '   ', title_provenance: 'ai-drafted' })).toBeNull();
    expect(generatedHeading({ title: 42, title_provenance: 'ai-drafted' })).toBeNull();
    expect(generatedHeading(undefined)).toBeNull();
  });
  it('an empty or missing description is null (no empty paragraph); the chip does not depend on it', () => {
    expect(generatedHeading({ title: 'T', description: '  ', title_provenance: 'ai-drafted' })).toMatchObject({ description: null, aiDrafted: true });
    expect(generatedHeading({ title: 'T', title_provenance: 'human-edited' })?.description).toBeNull();
  });
  it('a title present with no provenance shows no chip (only ai-drafted does)', () => {
    expect(generatedHeading({ title: 'T' })).toMatchObject({ aiDrafted: false });
  });
});

describe('sourceLink', () => {
  it('is the host without www and the full URL, for http and https', () => {
    expect(sourceLink('https://www.blogs.microsoft.com/blog/2026/12/08/ai-safety-cant-wait')).toEqual({ host: 'blogs.microsoft.com', url: 'https://www.blogs.microsoft.com/blog/2026/12/08/ai-safety-cant-wait' });
    expect(sourceLink('http://example.com/a')?.host).toBe('example.com');
  });
  it('is null for a typed question, another scheme, or text that only starts like a URL', () => {
    expect(sourceLink('Should frontier AI be paused?')).toBeNull();
    expect(sourceLink('javascript:alert(1)')).toBeNull();
    expect(sourceLink('ftp://example.com/x')).toBeNull();
    expect(sourceLink('https://')).toBeNull();
    expect(sourceLink(undefined)).toBeNull();
  });
});
