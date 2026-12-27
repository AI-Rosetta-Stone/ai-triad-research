import { describe, it, expect, vi, beforeEach } from 'vitest';
import { writePlainDescription, isRegenerateDisabled, isProtectedPlainDescription } from './regeneratePlainDescription';

const mockGenerateText = vi.fn();
vi.mock('@bridge', () => ({ api: { generateText: (...args: unknown[]) => mockGenerateText(...args) } }));

const LONG = 'A formal DOLCE description that is long enough';

describe('writePlainDescription', () => {
  beforeEach(() => { mockGenerateText.mockReset(); });

  it('returns the trimmed reply, marked ai-generated', async () => {
    mockGenerateText.mockResolvedValue({ text: '  Plain version.  \n' });
    await expect(writePlainDescription(LONG)).resolves.toEqual({ plain_description: 'Plain version.', plain_description_version: 'flash-lite:v1', plain_description_provenance: 'ai-generated' });
  });

  it.each(['Short', '[DEPRECATED] Some old description text here'])('%s is its own plain version, with no call', async (text) => {
    await expect(writePlainDescription(text)).resolves.toEqual({ plain_description: text, plain_description_version: null, plain_description_provenance: null });
    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it('throws when the call fails', async () => {
    mockGenerateText.mockRejectedValue(new Error('API error'));
    await expect(writePlainDescription(LONG)).rejects.toThrow('API error');
  });

  it('throws on an empty reply, so it is not silently missing', async () => {
    mockGenerateText.mockResolvedValue({ text: '   ' });
    await expect(writePlainDescription(LONG)).rejects.toThrow('empty reply');
  });
});

// t/3561: a missing description is not "being written": its button works.
describe('isRegenerateDisabled', () => {
  it('is off only while being written, or for a hand-fixed one (t/1898)', () => {
    expect(isRegenerateDisabled(false, undefined)).toBe(false);
    expect(isRegenerateDisabled(false, null)).toBe(false);
    expect(isRegenerateDisabled(true, 'ai-generated')).toBe(true);
    expect(isRegenerateDisabled(false, 'human-edited')).toBe(true);
  });
});

describe('plain_description_provenance (t/1898)', () => {
  it('isProtectedPlainDescription is true only for a hand-fixed provenance', () => {
    expect(isProtectedPlainDescription('human-edited')).toBe(true);
    expect(isProtectedPlainDescription('agent-corrected')).toBe(true);
    expect(isProtectedPlainDescription('ai-generated')).toBe(false);
    expect(isProtectedPlainDescription(null)).toBe(false);
    expect(isProtectedPlainDescription(undefined)).toBe(false);
  });
});
