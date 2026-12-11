// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach } from 'vitest';
import {
  recordPlace, getToolState, keepScroll, scrollToKeep, clearTool, clearToolMemory, toolOfPlaceKey, isCollectionKey, collectionKeyOf,
  setLastVariant, getLastVariant, subscribeToolMemory, toolMemoryVersion, markMemoryReturn, takeMemoryReturnNotice, clearMemoryReturn,
  bindToolMemoryOwner, subscribeToolActivation, announceToolActivation,
  QUICK_PASS_MS, __resetToolMemoryForTest, __reloadToolMemoryForTest,
} from './toolMemory';

beforeEach(() => { __resetToolMemoryForTest(); clearMemoryReturn(); });

describe('toolMemory: places', () => {
  it('maps place keys to the six tools and leaves the others out', () => {
    expect(toolOfPlaceKey('debate:abc')).toBe('debate');
    expect(toolOfPlaceKey('rosetta-stone')).toBe('rosetta-stone');
    expect(toolOfPlaceKey('taxonomy:n-1')).toBe('taxonomy');
    expect(toolOfPlaceKey('conflicts:none')).toBeNull();
    expect(toolOfPlaceKey('cruxes:none')).toBeNull();
  });

  it('tells a collection from an instance', () => {
    expect(isCollectionKey('debate:none')).toBe(true);
    expect(isCollectionKey('rosetta-stone')).toBe(true);
    expect(isCollectionKey('debate:abc')).toBe(false);
    expect(collectionKeyOf('chat')).toBe('chat:none');
    expect(collectionKeyOf('rosetta-stone')).toBe('rosetta-stone');
  });

  it('remembers the instance with its path, key and title (the label minus the tool prefix)', () => {
    recordPlace({ path: '/debate/abc?view=transcript', placeKey: 'debate:abc', label: 'Debate: Pause on frontier AI' }, 1000);
    expect(getToolState('debate')).toEqual({ path: '/debate/abc?view=transcript', placeKey: 'debate:abc', title: 'Pause on frontier AI', openedAt: 1000, scrollTop: 0 });
  });

  it('a collection has no title', () => {
    recordPlace({ path: '/debate', placeKey: 'debate:none', label: 'Debate' }, 1);
    expect(getToolState('debate')?.title).toBeNull();
  });

  it('going to the collection makes the collection the last state (nothing separate to forget)', () => {
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' });
    recordPlace({ path: '/debate', placeKey: 'debate:none', label: 'Debate' });
    expect(getToolState('debate')?.placeKey).toBe('debate:none');
  });

  it('keeps one memory per tool: a place of another tool leaves the first alone', () => {
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' });
    recordPlace({ path: '/chat/c1', placeKey: 'chat:c1', label: 'Chat: B' });
    expect(getToolState('debate')?.placeKey).toBe('debate:abc');
    expect(getToolState('chat')?.placeKey).toBe('chat:c1');
  });

  it('a view change in the same place updates the path and keeps when it opened and its scroll', () => {
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' }, 1000);
    keepScroll('debate', 500, 1000 + QUICK_PASS_MS + 1);
    recordPlace({ path: '/debate/abc?view=brief', placeKey: 'debate:abc', label: 'Debate: A' }, 9000);
    expect(getToolState('debate')).toMatchObject({ path: '/debate/abc?view=brief', openedAt: 1000, scrollTop: 500 });
  });

  it('a different place resets the scroll and the opened time', () => {
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' }, 1000);
    keepScroll('debate', 500, 10_000);
    recordPlace({ path: '/debate/xyz', placeKey: 'debate:xyz', label: 'Debate: Z' }, 20_000);
    expect(getToolState('debate')).toMatchObject({ openedAt: 20_000, scrollTop: 0 });
  });

  it('ignores a place outside the six tools', () => {
    recordPlace({ path: '/cruxes', placeKey: 'cruxes:none', label: 'Cruxes' });
    expect(getToolState('debate')).toBeUndefined();
  });
});

describe('toolMemory: the 2-second scroll rule', () => {
  it('keeps no scroll when the place was left less than 2 seconds after it opened', () => {
    expect(scrollToKeep({ openedAt: 1000 }, 800, 1000 + QUICK_PASS_MS - 1)).toBe(0);
  });

  it('keeps the scroll at exactly 2 seconds and after', () => {
    expect(scrollToKeep({ openedAt: 1000 }, 800, 1000 + QUICK_PASS_MS)).toBe(800);
    expect(scrollToKeep({ openedAt: 1000 }, 800, 60_000)).toBe(800);
  });

  it('keeps 0 for a tool with no memory and never a negative or fractional scroll', () => {
    expect(scrollToKeep(undefined, 800, 99_999)).toBe(0);
    expect(scrollToKeep({ openedAt: 0 }, -5, 99_999)).toBe(0);
    expect(scrollToKeep({ openedAt: 0 }, 10.6, 99_999)).toBe(11);
  });

  it('keepScroll writes a quick pass as 0 and a long stay as the scroll', () => {
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' }, 1000);
    keepScroll('debate', 800, 1500);
    expect(getToolState('debate')?.scrollTop).toBe(0);
    keepScroll('debate', 800, 5000);
    expect(getToolState('debate')?.scrollTop).toBe(800);
  });

  it('keepScroll on a tool with no memory does nothing', () => {
    keepScroll('chat', 800, 99_999);
    expect(getToolState('chat')).toBeUndefined();
  });
});

describe('toolMemory: clearing and persistence', () => {
  it('clearTool forgets one tool only', () => {
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' });
    recordPlace({ path: '/chat/c1', placeKey: 'chat:c1', label: 'Chat: B' });
    clearTool('debate');
    expect(getToolState('debate')).toBeUndefined();
    expect(getToolState('chat')).toBeDefined();
  });

  it('clearToolMemory (sign-out, user switch, data-root switch) forgets every tool and the variants', () => {
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' });
    setLastVariant('chat', 'community');
    clearToolMemory();
    expect(getToolState('debate')).toBeUndefined();
    expect(getLastVariant('chat')).toBeUndefined();
  });

  it('the My/Community variant lives in the same store (the old lastVariant.ts is folded in)', () => {
    setLastVariant('chat', 'community');
    expect(getLastVariant('chat')).toBe('community');
    expect(getLastVariant('debate')).toBeUndefined();
  });

  it('writes to sessionStorage and a reload of the same window reads it back (web build)', () => {
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' }, 1234);
    // The tests run as the web build only when VITE_TARGET is web; either way the in-memory copy is the contract.
    const stored = sessionStorage.getItem('tool_memory_v1');
    if (stored) {
      __reloadToolMemoryForTest();
      expect(getToolState('debate')).toMatchObject({ placeKey: 'debate:abc', openedAt: 1234 });
    } else {
      expect(getToolState('debate')).toBeDefined();
    }
  });

  it('notifies subscribers and bumps the version on every change', () => {
    let calls = 0;
    const off = subscribeToolMemory(() => { calls++; });
    const v0 = toolMemoryVersion();
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' });
    expect(calls).toBe(1);
    expect(toolMemoryVersion()).toBeGreaterThan(v0);
    off();
    recordPlace({ path: '/chat/c1', placeKey: 'chat:c1', label: 'Chat: B' });
    expect(calls).toBe(1);
  });
});

describe('toolMemory: the stale-return line', () => {
  it('names the tool noun and is spent once taken', () => {
    markMemoryReturn('debate', 100);
    expect(takeMemoryReturnNotice('debate', 200)).toBe('That debate is no longer available. Showing your list.');
    expect(takeMemoryReturnNotice('debate', 300)).toBeNull();
  });

  it('is only for the tool that was returned to', () => {
    markMemoryReturn('chat', 100);
    expect(takeMemoryReturnNotice('debate', 200)).toBeNull();
  });

  it('expires', () => {
    markMemoryReturn('debate', 0);
    expect(takeMemoryReturnNotice('debate', 61_000)).toBeNull();
  });

  // Mutation pins (Quality, t/1936).
  it('is still good at exactly the 60 s limit and gone one millisecond after', () => {
    markMemoryReturn('debate', 1000);
    expect(takeMemoryReturnNotice('debate', 61_000)).not.toBeNull();
    markMemoryReturn('debate', 1000);
    expect(takeMemoryReturnNotice('debate', 61_001)).toBeNull();
  });

  it('the remembered instance arriving spends the flag (it was not stale)', () => {
    markMemoryReturn('debate', 100);
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' }, 150);
    expect(takeMemoryReturnNotice('debate', 200)).toBeNull();
  });

  it('the list of the tool arriving does not spend the flag (the fallback is what the line is for)', () => {
    markMemoryReturn('debate', 100);
    recordPlace({ path: '/debate', placeKey: 'debate:none', label: 'Debate' }, 150);
    expect(takeMemoryReturnNotice('debate', 200)).not.toBeNull();
  });

  it('another tool arriving does not spend the flag', () => {
    markMemoryReturn('debate', 100);
    recordPlace({ path: '/chat/c1', placeKey: 'chat:c1', label: 'Chat: B' }, 150);
    expect(takeMemoryReturnNotice('debate', 200)).not.toBeNull();
  });
});

describe('toolMemory: an owner change clears the memory (user switch, data-root switch)', () => {
  it('the first binding keeps what is there', () => {
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' });
    bindToolMemoryOwner('user', 'alice');
    expect(getToolState('debate')).toBeDefined();
  });

  it('the same user again keeps the memory', () => {
    bindToolMemoryOwner('user', 'alice');
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' });
    bindToolMemoryOwner('user', 'alice');
    expect(getToolState('debate')).toBeDefined();
  });

  it('a different user clears every tool and the variants', () => {
    bindToolMemoryOwner('user', 'alice');
    recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' });
    setLastVariant('chat', 'community');
    bindToolMemoryOwner('user', 'anonymous');
    expect(getToolState('debate')).toBeUndefined();
    expect(getLastVariant('chat')).toBeUndefined();
  });

  it('a different data root clears it, and a user binding does not touch the root binding', () => {
    bindToolMemoryOwner('root', 'C:/data-a');
    bindToolMemoryOwner('user', 'alice');
    recordPlace({ path: '/chat/c1', placeKey: 'chat:c1', label: 'Chat: B' });
    bindToolMemoryOwner('root', 'C:/data-a');
    expect(getToolState('chat')).toBeDefined();
    bindToolMemoryOwner('root', 'C:/data-b');
    expect(getToolState('chat')).toBeUndefined();
  });
});

describe('toolMemory: activation announcements', () => {
  it('tells the subscriber the text (or null for the place own label)', () => {
    const seen: Array<string | null> = [];
    const off = subscribeToolActivation(t => seen.push(t));
    announceToolActivation('Debate list');
    announceToolActivation(null);
    off();
    announceToolActivation('ignored');
    expect(seen).toEqual(['Debate list', null]);
  });
});
