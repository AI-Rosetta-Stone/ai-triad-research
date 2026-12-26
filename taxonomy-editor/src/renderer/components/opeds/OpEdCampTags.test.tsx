// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { screen, fireEvent, within } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import userEvent from '@testing-library/user-event';
import { createTopicContext, type TopicManifest } from '@lib/topic/browser';
const packA = JSON.parse(readFileSync(resolve(__dirname, '../../../../../lib/topic/__fixtures__/two-pack/pack-a/topic.json'), 'utf-8')) as TopicManifest;

const shared = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('../perspectiveProfile/openPerspectiveProfile', () => ({ openPerspectiveProfile: shared.open }));

import { OpEdCampTags } from './OpEdCampTags';
import { getPerspectiveProfile } from '@lib/electron-shared/perspectiveProfiles';

describe('OpEdCampTags (t/3703)', () => {
  it('renders one tag per camp with the fixed-palette class', () => {
    const { container } = render(<OpEdCampTags camps={['acc', 'saf']} />);
    expect(container.querySelectorAll('.oped-camptag').length).toBe(2);
    expect(container.querySelector('.oped-camptag-acc')).toHaveTextContent('Acc');
    expect(container.querySelector('.oped-camptag-saf')).toHaveTextContent('Saf');
  });

  it('renders nothing for an unresolvable camp key rather than crashing', () => {
    const { container } = render(<OpEdCampTags camps={['not-a-camp']} />);
    expect(container.querySelectorAll('.oped-camptag').length).toBe(0);
  });

  it('renders an empty wrapper for zero camps', () => {
    const { container } = render(<OpEdCampTags camps={[]} />);
    expect(container.querySelector('.oped-camptags')).toBeInTheDocument();
    expect(container.querySelectorAll('.oped-camptag').length).toBe(0);
  });
});

describe('OpEdCampTags about (t/1394, D-36 A): the tag opens the About this perspective card', () => {
  const card = () => screen.queryByRole('dialog', { name: 'About this perspective' });

  it('by default the tags stay plain spans: no button, so a caller that wraps them in its own chip (Chat) gets no nested button', () => {
    const { container } = render(<OpEdCampTags camps={['acc', 'skp']} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.querySelectorAll('span.oped-camptag').length).toBe(2);
  });

  it('with about, each tag is a button named by the full camp name plus a hidden " about this perspective", keeping the tag classes', () => {
    render(<OpEdCampTags camps={['acc', 'saf', 'skp']} about />);
    expect(screen.getAllByRole('button')).toHaveLength(3);
    for (const [camp, full] of [['acc', 'Accelerationist'], ['saf', 'Safetyist'], ['skp', 'Skeptic']] as const) {
      const b = screen.getByRole('button', { name: `${{acc:'Acc',saf:'Saf',skp:'Skp'}[camp]} ${full} about this perspective` });
      expect(b.className).toContain(`oped-camptag oped-camptag-${camp}`);
      expect(b.className).toContain('perspective-chip');
    }
  });

  it('a click opens the card for that camp with its popover summary; the other camps stay closed', async () => {
    render(<OpEdCampTags camps={['acc', 'skp']} about />);
    await userEvent.click(screen.getByRole('button', { name: 'Skp Skeptic about this perspective' }));
    const c = card()!;
    expect(c).toBeTruthy();
    expect(within(c).getByText(getPerspectiveProfile('skeptic').popoverSummary)).toBeInTheDocument();
    expect(within(c).queryByText(getPerspectiveProfile('accelerationist').popoverSummary)).toBeNull();
  });

  it('works for the long camp keys the Op-Ed list uses too', async () => {
    render(<OpEdCampTags camps={['safetyist']} about />);
    await userEvent.click(screen.getByRole('button', { name: 'Saf Safetyist about this perspective' }));
    expect(within(card()!).getByText(getPerspectiveProfile('safetyist').popoverSummary)).toBeInTheDocument();
  });

  it('a click does not reach the list row that holds the tag', () => {
    const onRow = vi.fn();
    render(<div role="row" onClick={onRow}><OpEdCampTags camps={['acc']} about /></div>);
    fireEvent.click(screen.getByRole('button', { name: 'Acc Accelerationist about this perspective' }));
    expect(onRow).not.toHaveBeenCalled();
    expect(card()).toBeTruthy();
  });

  it('Enter and Space on a tag do not reach the row key handler (which would open the row), but Tab does', () => {
    const onRowKey = vi.fn();
    render(<div role="row" onKeyDown={onRowKey}><OpEdCampTags camps={['acc']} about /></div>);
    const b = screen.getByRole('button', { name: 'Acc Accelerationist about this perspective' });
    fireEvent.keyDown(b, { key: 'Enter' });
    fireEvent.keyDown(b, { key: ' ' });
    expect(onRowKey).not.toHaveBeenCalled();
    fireEvent.keyDown(b, { key: 'Tab' });
    expect(onRowKey).toHaveBeenCalledTimes(1);
  });
});

// t/1451 (Design, p/18#374): the tag button measured 49x19 px on prod; jsdom has no layout, so the rule is pinned in the CSS.
describe('OpEdCampTags target size (t/1451)', () => {
  it('the tag as a button has a 24 px minimum height', () => {
    const css = readFileSync(resolve(__dirname, 'OpEdCampTags.css'), 'utf8');
    const rule = /\.oped-camptag\.perspective-chip\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/min-height:\s*24px/);
  });
});

describe('OpEdCampTags on another topic (t/3348)', () => {
  const topic = createTopicContext(packA as TopicManifest, { packRoot: '<test>' });

  it('draws the topic\'s own camps by key or prefix, coloured by data-camp, with no AI profile button', () => {
    const [first, second] = topic.camps;
    const { container } = render(<OpEdCampTags camps={[first!.key, second!.prefix, 'acc'] as never} about />, topic);
    const tags = [...container.querySelectorAll('.oped-camptag')];
    expect(tags.map(t => t.getAttribute('data-camp'))).toEqual([first!.prefix, second!.prefix]);
    expect(tags[0]!.textContent).toContain(first!.label);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
