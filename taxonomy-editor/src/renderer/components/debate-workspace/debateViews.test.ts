// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §0, §3): the pure view model.
import { describe, it, expect } from 'vitest';
import { parseView, parseHow, parseAt, withHow, resolveView, withView, tierOfView, effectiveTier, cardDefaultTier, DEBATE_VIEWS, VIEW_LABEL } from './debateViews';

describe('parseView', () => {
  it('reads a valid ?view=, whatever else is in the query', () => {
    expect(parseView('/debate/d1?view=report')).toBe('report');
    expect(parseView('/debate/d1?community=1&view=transcript&from=home')).toBe('transcript');
    expect(parseView('/debate/d1?view=brief')).toBe('brief');
  });
  it('is null when it is missing, empty or unknown (an unknown value is not a view)', () => {
    expect(parseView('/debate/d1')).toBeNull();
    expect(parseView('/debate/d1?view=')).toBeNull();
    expect(parseView('/debate/d1?view=summary')).toBeNull();
    expect(parseView(null)).toBeNull();
    expect(parseView(undefined)).toBeNull();
  });
});

describe('resolveView: the default rule', () => {
  it('opens on the Report when a synthesis exists and nothing is requested, else on the Brief', () => {
    expect(resolveView(null, true)).toBe('report');
    expect(resolveView(null, false)).toBe('brief');
  });
  it('honours a requested Brief or Transcript either way', () => {
    expect(resolveView('brief', true)).toBe('brief');
    expect(resolveView('transcript', false)).toBe('transcript');
  });
  it('a Report asked for with no synthesis is the Brief (a link with ?view=report and nothing to show)', () => {
    expect(resolveView('report', false)).toBe('brief');
    expect(resolveView('report', true)).toBe('report');
  });
});

describe('withView', () => {
  it('sets the view and keeps every other parameter', () => {
    expect(withView('/debate/d1', 'brief')).toBe('/debate/d1?view=brief');
    expect(withView('/debate/d1?community=1', 'report')).toBe('/debate/d1?community=1&view=report');
    expect(withView('/debate/d1?view=brief&from=home', 'transcript')).toBe('/debate/d1?view=transcript&from=home');
  });
});

describe('the statement length a view sets', () => {
  it('Brief is brief and Transcript is full (detailed)', () => {
    expect(tierOfView('brief')).toBe('brief');
    expect(tierOfView('transcript')).toBe('detailed');
    expect(tierOfView('report')).toBe('brief');
  });
  it('in Statement mode the view decides, whatever length was stored; Why and How keep the stored tier', () => {
    expect(effectiveTier('detailed', 'brief')).toBe('brief');
    expect(effectiveTier('brief', 'transcript')).toBe('detailed');
    expect(effectiveTier('medium', 'transcript')).toBe('detailed');
    expect(effectiveTier('why', 'transcript')).toBe('why');
    expect(effectiveTier('reasoning', 'brief')).toBe('reasoning');
  });
  it('a card outside the workspace (no view) keeps the stored tier', () => {
    expect(cardDefaultTier('detailed', null)).toBe('detailed');
    expect(cardDefaultTier('detailed', 'brief')).toBe('brief');
    expect(cardDefaultTier('why', 'brief')).toBe('why');
  });
});

describe('the Terms view (t/1809)', () => {
  it('parses ?view=terms', () => {
    expect(parseView('/debate/d1?view=terms')).toBe('terms');
  });
  it('is shown when the debate has terms, else it falls back to the Report or the Brief', () => {
    expect(resolveView('terms', true, true)).toBe('terms');
    expect(resolveView('terms', false, true)).toBe('terms');
    expect(resolveView('terms', true, false)).toBe('report');
    expect(resolveView('terms', false, false)).toBe('brief');
    expect(resolveView('terms', false)).toBe('brief');
  });
  it('is never the default view', () => {
    expect(resolveView(null, true, true)).toBe('report');
    expect(resolveView(null, false, true)).toBe('brief');
  });
  it('holds no statements: its tier is the brief one, and it follows Transcript (How (details) is last, t/1812)', () => {
    expect(tierOfView('terms')).toBe('brief');
    expect(DEBATE_VIEWS).toEqual(['report', 'brief', 'transcript', 'terms', 'evidence', 'how']);
    expect(VIEW_LABEL.terms).toBe('Terms');
  });
});

describe('the Evidence view (t/3167)', () => {
  it('sits directly under Terms and above How (details)', () => {
    expect(DEBATE_VIEWS.indexOf('evidence')).toBe(DEBATE_VIEWS.indexOf('terms') + 1);
    expect(VIEW_LABEL.evidence).toBe('Evidence');
  });
  it('a saved ?view=evidence is read, and opens the page only when the debate has evidence', () => {
    expect(parseView('?view=evidence')).toBe('evidence');
    expect(resolveView('evidence', true, false, true)).toBe('evidence');
    expect(resolveView('evidence', true, false, false)).toBe('report');
    expect(resolveView('evidence', false, false, false)).toBe('brief');
  });
});

describe('the How (details) view (t/1812)', () => {
  it('parses ?view=how, ?how= and ?at=, and writes them without touching other parameters', () => {
    expect(parseView('/debate/d1?view=how&how=transcript')).toBe('how');
    expect(parseHow('/debate/d1?view=how&how=transcript')).toBe('transcript');
    expect(parseHow('/debate/d1?view=how')).toBeNull();
    expect(parseAt('/debate/d1?view=how&how=theory&at=gaps')).toBe('gaps');
    expect(withHow('/debate/d1?community=1&view=brief', 'gaps')).toBe('/debate/d1?community=1&view=how&how=gaps');
    expect(withHow('/debate/d1?view=how&how=theory&at=gaps', 'transcript')).toBe('/debate/d1?view=how&how=transcript');
    expect(withHow('/debate/d1', 'theory', 'grounding')).toBe('/debate/d1?view=how&how=theory&at=grounding');
  });
  it('is always available (it holds the theory page) and has the label How (details)', () => {
    expect(resolveView('how', false)).toBe('how');
    expect(resolveView('how', true)).toBe('how');
    expect(VIEW_LABEL.how).toBe('How (details)');
    expect(tierOfView('how')).toBe('brief');
  });
  it('another view drops the item and the heading', () => {
    expect(withView('/debate/d1?view=how&how=gaps&at=x', 'brief')).toBe('/debate/d1?view=brief');
  });
});
