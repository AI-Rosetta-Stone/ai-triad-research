import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { PovShortLegend } from './PovShortLegend';

describe('PovShortLegend (t/1189 follow-up)', () => {
  it('spells out the three short forms in one visible line', () => {
    renderWithTopic(<PovShortLegend />);
    expect(screen.getByText('Acc Accelerationist, Saf Safetyist, Skp Skeptic')).toBeInTheDocument();
  });

  it('another topic: its camps, in its order, short form then name (nothing of the AI topic)', () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'two-camp' };
    manifest.camps = ['skeptic', 'safetyist'].map(k => manifest.camps.find(c => c.key === k)!);
    renderWithTopic(<PovShortLegend />, createTopicContext(manifest, { packRoot: '<test>' }));
    expect(screen.getByText('Skp Skeptic, Saf Safetyist')).toBeInTheDocument();
  });
});
