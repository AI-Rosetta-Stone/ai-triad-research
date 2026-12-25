// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3295: on a topic other than AI the New op-ed dialog says so when it opens and Draft is off.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, fireEvent, cleanup } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { NewOpEdDialog } from './NewOpEdDialog';

const h = vi.hoisted(() => ({ createOpEdSet: vi.fn() }));

vi.mock('@bridge', () => ({
  api: {
    hasApiKey: vi.fn().mockResolvedValue(true),
    createOpEdSet: h.createOpEdSet,
    documentExtractionAvailable: vi.fn().mockResolvedValue(true),
    onOpEdProgress: vi.fn(() => () => {}),
  },
  isElectronMode: () => true,
}));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ user: 'u', anonymous: false, idp: 'github' }) }));

const LINE = /Op-eds can only be written on the AI topic for now\./;

function otherTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string };
  manifest.id = 'tidal-power';
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

const open = (topic = BUILTIN_AI_CONTEXT) => renderWithTopic(<NewOpEdDialog open onClose={vi.fn()} onCreated={vi.fn()} initialTopic="Grid permits" />, topic);
const draft = () => screen.getByRole('button', { name: /^Draft/ });

describe('NewOpEdDialog on another topic (t/3295)', () => {
  afterEach(cleanup);

  it('says so on open, with Draft off even when the form is complete', () => {
    open(otherTopic());
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(draft().getAttribute('aria-disabled')).toBe('true');
    expect(draft().getAttribute('aria-describedby')).toBe('oped-start-reason');
    fireEvent.click(draft());
    expect(h.createOpEdSet).not.toHaveBeenCalled();
  });

  it('says nothing on the AI topic and leaves Draft on', () => {
    open();
    expect(screen.queryByText(LINE)).toBeNull();
    expect(draft().getAttribute('aria-disabled')).toBe('false');
  });
});
