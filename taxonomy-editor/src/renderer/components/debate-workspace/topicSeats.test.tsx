// t/3128: the debate workspace reads the open topic's seat list; another topic never shows an AI camp name.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { useDebateStore } from '../../hooks/useDebateStore';
import { usePreferencesStore } from '../../store/preferencesStore';
import { NextRoundsSection } from './NextRoundsSection';
import { DebateHeader } from './DebateHeader';

function tidalTopic() {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'tidal' };
  const [first, second] = manifest.camps;
  manifest.camps = [
    { ...first, key: 'harbourmaster', prefix: 'hbr', label: 'Harbourmaster' },
    { ...second, key: 'fisher', prefix: 'fsh', label: 'Fisher' },
  ];
  return createTopicContext(manifest, { packRoot: '<test>' });
}

describe('debate workspace seats (t/3128)', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ viewMode: 'advanced' });
    useDebateStore.setState({ communityReadOnly: false, debateGenerating: false, togglePover: vi.fn() } as never);
  });

  it('NextRoundsSection lists the topic\'s camps and no AI camp', () => {
    useDebateStore.setState({ activeDebate: { active_povers: ['harbourmaster'], transcript: [] } as never });
    renderWithTopic(<NextRoundsSection />, tidalTopic());
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.getByRole('checkbox', { name: /Harbourmaster/ })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /Fisher/ })).toBeTruthy();
    expect(screen.queryByText(/Accelerationist|Safetyist|Skeptic/)).toBeNull();
  });

  it('DebateHeader shows the topic\'s camps as debaters, with no profile chip for a camp that has none', () => {
    const debate = {
      id: 'd1', phase: 'debate', transcript: [], active_povers: ['harbourmaster', 'fisher'],
      topic: { original: 'Who pays?', final: 'Who pays?' },
    };
    renderWithTopic(<DebateHeader activeDebate={debate as never} actions={null} />, tidalTopic());
    expect(screen.getByText('Harbourmaster')).toBeTruthy();
    expect(screen.getByText('Fisher')).toBeTruthy();
    expect(screen.getByText('2 positions')).toBeTruthy();
    expect(screen.queryByText(/Accelerationist|Safetyist|Skeptic/)).toBeNull();
    expect(screen.queryByRole('button', { name: /about this perspective/ })).toBeNull();
  });
});
