// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '@lib/topic/browser';
import { TopicProvider } from '../../topic/TopicProvider';
import { CampBadge } from './CampBadge';

const badge = (camp: string, topic: TopicContext = BUILTIN_AI_CONTEXT): HTMLElement =>
  render(<TopicProvider topic={topic}><CampBadge camp={camp} /></TopicProvider>).container.firstElementChild as HTMLElement;

describe('CampBadge (t/2757)', () => {
  it('takes the prefix and short label from the topic for a camp key or a prefix', () => {
    for (const camp of ['skeptic', 'skp']) {
      const el = badge(camp);
      expect(el.className).toBe('pov-badge');
      expect(el.style.getPropertyValue('--camp-color')).toBe('var(--color-skp)');
      expect(el.style.getPropertyValue('--camp-tint')).toBe('var(--color-skp-bg)');
      expect(el.textContent).toBe('SKP');
    }
  });

  it('works for another topic whose camp key does not start with its prefix', () => {
    const other = { id: 'other', campByKey: (k: string) => (k === 'growth' ? { prefix: 'pro', shortLabel: 'Pro' } : undefined), campByPrefix: () => undefined } as unknown as TopicContext;
    const el = badge('growth', other);
    expect(el.style.getPropertyValue('--camp-color')).toBe('var(--color-pro)');
    expect(el.textContent).toBe('PRO');
  });
});
