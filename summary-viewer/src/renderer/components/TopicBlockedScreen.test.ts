// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3367/t/3368: the wording matrix for the blocking screen, rendered for real with the server renderer (no DOM needed),
// the same pattern as RefreshRefusalPanel.test.ts. The wording is Design-approved (t/3367#3) and pinned here byte for byte.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import TopicBlockedScreen, { blockingMessageFor, gateStateFromFetchFailure } from './TopicBlockedScreen';
import type { TopicGateState } from '../../main/topicGate';

// renderToStaticMarkup escapes apostrophes as &#x27; (React 19); decode them so the assertions pin the text the user actually sees.
const render = (gate: TopicGateState): string => renderToStaticMarkup(createElement(TopicBlockedScreen, { gate })).replace(/&#x27;/g, "'");

describe('TopicBlockedScreen (t/3367: the wording Design approved)', () => {
  it('other_topic names the topic, points at the Taxonomy Editor, and carries the restart line', () => {
    const gate: TopicGateState = { open: false, reason: 'other_topic', topicId: 'energy-policy', topicName: 'Energy Policy' };
    const html = render(gate);
    expect(html).toContain("Summary Viewer can't open Energy Policy yet");
    expect(html).toContain('Open this topic in the Taxonomy Editor.');
    expect(html).toContain('Summary Viewer will only open the AI topic for now.');
    expect(html).toContain('If you switch to the AI topic, restart Summary Viewer.');
    expect(html).toContain('<h1');
  });

  it('in_setup says the topic is still being set up and names the Taxonomy Editor (Design, t/3367#3)', () => {
    const html = render({ open: false, reason: 'in_setup' });
    expect(html).toContain('This topic is still being set up');
    expect(html).toContain('Finish the setup in the Taxonomy Editor.');
    expect(html).toContain('Summary Viewer will only open the AI topic for now.');
    expect(html).toContain('If you switch to the AI topic, restart Summary Viewer.');
  });

  it('broken gives the reason in small muted text and says to repair topic.json', () => {
    const html = render({ open: false, reason: 'broken', detail: 'topic.json is not valid JSON' });
    expect(html).toContain('The topic folder could not be read');
    expect(html).toContain('Repair its topic.json, then restart Summary Viewer.');
    expect(html).toContain('topic.json is not valid JSON');
    expect(html).toContain('topic-blocked-detail');
    // The broken state does not carry the restart-line variant the other two states use.
    expect(html).not.toContain('If you switch to the AI topic');
  });

  it('an open gate blocks nothing', () => {
    expect(blockingMessageFor({ open: true })).toBeNull();
    expect(render({ open: true })).toBe('');
  });
});

describe('gateStateFromFetchFailure (t/3367: the gate call itself failed; Design p/426#26: its own reason and wording)', () => {
  it('maps an Error rejection to the check_failed state with the message as detail', () => {
    const gate = gateStateFromFetchFailure(new Error('The IPC channel get-topic-gate failed'));
    expect(gate).toEqual({ open: false, reason: 'check_failed', detail: 'The IPC channel get-topic-gate failed' });
    const html = render(gate);
    expect(html).toContain('Summary Viewer could not check the topic');
    expect(html).toContain('Restart Summary Viewer.');
    expect(html).toContain('The IPC channel get-topic-gate failed');
    // Design (p/426#26): the fetch failure must not borrow the broken state's repair-topic.json line.
    expect(html).not.toContain('Repair its topic.json');
  });

  it('maps a non-Error rejection through String()', () => {
    expect(gateStateFromFetchFailure('plain string failure')).toEqual({ open: false, reason: 'check_failed', detail: 'plain string failure' });
  });
});
