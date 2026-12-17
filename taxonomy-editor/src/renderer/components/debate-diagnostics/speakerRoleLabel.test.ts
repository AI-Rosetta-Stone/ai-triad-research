// t/2463: the diagnostics' one entry point to debateRoleLabel's speaker.
import { describe, it, expect } from 'vitest';
import { roleSpeakerLabel } from './speakerRoleLabel';

describe('roleSpeakerLabel', () => {
  it('a camp or the user is not a role speaker (the caller keeps its own label)', () => {
    for (const s of ['accelerationist', 'safetyist', 'skeptic', 'user', 'document']) expect(roleSpeakerLabel(s, 'statement')).toBeNull();
  });

  it("with no entry type, 'system' and 'moderator' read as the generic role: the Moderator", () => {
    expect(roleSpeakerLabel('system')).toBe('Moderator');
    expect(roleSpeakerLabel('moderator')).toBe('Moderator');
  });

  it("the entry type picks the role, and it is never 'System'", () => {
    const roles = ['system', 'statement', 'opening', 'question', 'probing', 'intervention', 'answer', 'reflection', 'clarification', 'concluding', 'synthesis', 'fact-check', 'weird'].map(t => roleSpeakerLabel('system', t));
    expect(roles).toEqual(['Moderator', 'Moderator', 'Moderator', 'Moderator', 'Moderator', 'Moderator', 'Moderator', 'Moderator', 'Moderator', 'Rapporteur', 'Rapporteur', 'Fact-checker', 'Debate note']);
    expect(roles).not.toContain('System');
  });
});
