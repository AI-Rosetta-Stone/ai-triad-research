// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2761 step 2: the sign-in page and llms.txt describe the DEFAULT topic. With a fixture topic as the default neither holds AI text; the AI topic is unchanged.

import { describe, it, expect, afterEach } from 'vitest';
import { buildLoginPage } from '../loginPage.js';
import { loginHeroFor, setLoginHeroAiTopicId } from '../loginHero.js';
import { buildLlmsTxt } from '../llmsTxt.js';
import { setDefaultTopicLayout, requireDefaultTopicLayout, resetDefaultTopicLayoutForTests } from '../storage/defaultTopicLayout.js';
import { getDataRoot } from '../config.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const AI_TEXT = /accelerationist|safetyist|skeptic|frontier AI|AI policy|three-agent/i;
/** The fixture topic, under the live data root (the slot answers only for the root its context was read for), with or without its own intro copy. */
const energy = (intro: TopicContext['intro'] = {}): TopicContext => ({ ...nonAiTopicContext(), packRoot: getDataRoot(), intro } as TopicContext);
/** The body only: the style sheet declares the AI camps' colour variables whatever the topic. */
const specimen = (html: string): string => html.slice(html.indexOf('<div class="specimen">'), html.indexOf('</section>', html.indexOf('<div class="specimen">')));

setLoginHeroAiTopicId(String(BUILTIN_AI_CONTEXT.id)); // server.ts does this at boot
afterEach(() => resetDefaultTopicLayoutForTests());

describe('the sign-in page specimen follows the default topic (t/2761)', () => {
  it('a topic with no intro copy shows no sample question and no voices, and no AI text', () => {
    setDefaultTopicLayout(energy());
    const html = buildLoginPage(true);
    expect(specimen(html)).not.toContain('class="question"');
    expect(specimen(html)).not.toContain('class="voice ');
    expect(specimen(html)).toContain('class="coda"');
    expect(specimen(html)).not.toMatch(AI_TEXT);
  });

  it('a topic with intro copy shows ITS question and voices, named and coloured from its camps, escaped', () => {
    const topic = energy({ sampleQuestion: 'Should the grid <pay>?', voices: { utilities: 'Build it "now".', regulators: 'Show the cost.' } });
    setDefaultTopicLayout(topic);
    const html = specimen(buildLoginPage(true));
    expect(html).toContain('Should the grid &lt;pay&gt;?');
    expect(html).toContain('Build it &quot;now&quot;.');
    for (const camp of topic.camps) { expect(html).toContain(`>${camp.label}</span>`); expect(html).toContain(`color:${camp.color};`); }
    expect(html).not.toMatch(AI_TEXT);
  });

  it('a camp keyed like an Object member, with no pack voice for it, shows no voice and does not break the page (Security, #8333)', () => {
    const t = energy();
    setDefaultTopicLayout({ ...t, camps: t.camps.map((c, i) => (i === 0 ? { ...c, key: 'constructor' } : c)) } as TopicContext);
    expect(specimen(buildLoginPage(true))).not.toContain('class="voice ');
  });

  it('a required layout that is not read yet shows no specimen copy, never the AI one', () => {
    requireDefaultTopicLayout();
    const html = specimen(buildLoginPage(true));
    expect(html).not.toContain('class="voice ');
    expect(html).not.toMatch(AI_TEXT);
  });

  it('the AI topic and a server with no topic context show the AI specimen', () => {
    expect(loginHeroFor(BUILTIN_AI_CONTEXT)).toEqual(loginHeroFor(null));
    expect(loginHeroFor(null).voices.map((v) => v.short)).toEqual(['acc', 'saf', 'skp']);
  });
});

describe('llms.txt describes the default topic (t/2761)', () => {
  it('another topic: its name, summary and camp labels, and no AI text in the description', () => {
    const t = nonAiTopicContext();
    const text = buildLlmsTxt(t.camps, { name: t.name, summary: t.summary });
    expect(text).toContain(`> ${t.name}: ${t.summary}`);
    expect(text).toContain('> Perspectives: Utilities and Regulators');
    // the node-id paragraph is rewritten by matching the AI template: a positive assertion, so a template edit cannot silently stop matching (Quality, #8333)
    expect(text).toContain('where `pov` is one of `utl` (Utilities), `reg` (Regulators), or `cc` (Cross-cutting), and `category`');
    expect(text).toContain('saved multi-agent debate runs');
    expect(text).not.toMatch(AI_TEXT);
  });
});
