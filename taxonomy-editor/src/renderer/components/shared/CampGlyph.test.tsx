// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { CampGlyph, povToCamp, useSpeakerCamp } from './CampGlyph';
import type { CampKey } from './CampGlyph';

describe('CampGlyph', () => {
  const camps: CampKey[] = ['acc', 'saf', 'skp'];

  it.each(camps)('renders an SVG for camp "%s"', (camp) => {
    const { container } = renderWithTopic(<CampGlyph camp={camp} />);
    const svg = container.querySelector('svg');
    expect(svg).toBeInTheDocument();
    expect(svg).toHaveAttribute('width', '1em');
    expect(svg).toHaveAttribute('height', '1em');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  });

  it('uses currentColor for stroke (theme-adaptive)', () => {
    const { container } = renderWithTopic(<CampGlyph camp="acc" />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('stroke', 'currentColor');
    expect(svg).toHaveAttribute('fill', 'none');
  });

  it('accepts a custom size', () => {
    const { container } = renderWithTopic(<CampGlyph camp="saf" size={24} />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('width', '1.5em');
    expect(svg).toHaveAttribute('height', '1.5em');
  });

  it('accepts a custom className', () => {
    const { container } = renderWithTopic(<CampGlyph camp="skp" className="test-cls" />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveClass('test-cls');
  });

  it('renders distinct SVG paths per camp', () => {
    const contents = camps.map((camp) => {
      const { container } = renderWithTopic(<CampGlyph camp={camp} />);
      return container.querySelector('svg')!.innerHTML;
    });
    expect(new Set(contents).size).toBe(3);
  });
});

describe('CampGlyph on another topic (t/2757)', () => {
  const packTopic = () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'two-camp' };
    manifest.camps = ['skeptic', 'safetyist'].map(k => manifest.camps.find(c => c.key === k)!);
    manifest.camps[0] = { ...manifest.camps[0], glyph: 'star' };
    manifest.camps[1] = { ...manifest.camps[1], glyph: { paths: ['M1 1h22'] } };
    return createTopicContext(manifest, { packRoot: '<test>' });
  };

  it('draws the glyph the topic declares, a named one or the pack own paths, by key or prefix', () => {
    const topic = packTopic();
    const star = renderWithTopic(<CampGlyph camp="skp" />, topic).container.querySelector('path')!.getAttribute('d');
    expect(star).toContain('M12 3l2.7 5.8');
    const own = renderWithTopic(<CampGlyph camp="safetyist" />, topic).container.querySelector('path')!.getAttribute('d');
    expect(own).toBe('M1 1h22');
  });

  it('draws nothing for something that is no camp of the topic', () => {
    expect(renderWithTopic(<CampGlyph camp="acc" />, packTopic()).container.querySelector('svg')).toBeNull();
  });
});

describe('useSpeakerCamp (t/2757)', () => {
  const Probe = () => { const camp = useSpeakerCamp(); return <p>{['skeptic', 'accelerationist', 'moderator'].map(k => camp(k) ?? '-').join(' ')}</p>; };

  it('answers the prefix for a camp of the topic on screen, and nothing for anyone else', () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'one-camp' };
    manifest.camps = [manifest.camps.find(c => c.key === 'skeptic')!];
    const topic = createTopicContext(manifest, { packRoot: '<test>' });
    expect(renderWithTopic(<Probe />, topic).container.textContent).toBe('skp - -');
    expect(renderWithTopic(<Probe />).container.textContent).toBe('skp acc -');
  });
});

describe('povToCamp', () => {
  it('maps full POV names to camp keys', () => {
    expect(povToCamp('accelerationist')).toBe('acc');
    expect(povToCamp('safetyist')).toBe('saf');
    expect(povToCamp('skeptic')).toBe('skp');
  });

  it('returns undefined for unknown POV names', () => {
    expect(povToCamp('unknown')).toBeUndefined();
    expect(povToCamp('')).toBeUndefined();
  });
});
