import { describe, it, expect, vi, beforeEach } from 'vitest';
import { regeneratePlainDescription, triggerPovNodeRegeneration, triggerSituationNodeRegeneration, isProtectedPlainDescription, regenerateBlockedReason } from './regeneratePlainDescription';

const mockGenerateText = vi.fn();
vi.mock('@bridge', () => ({ api: { generateText: (...args: unknown[]) => mockGenerateText(...args) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

describe('regeneratePlainDescription', () => {
  let updateNode: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    updateNode = vi.fn();
    mockGenerateText.mockReset();
  });

  it('generates plain description via AI', async () => {
    mockGenerateText.mockResolvedValue({ text: 'Plain version of description.' });
    await regeneratePlainDescription('acc-beliefs-001', 'A formal DOLCE description that is long enough', updateNode);
    expect(mockGenerateText).toHaveBeenCalledOnce();
    expect(updateNode).toHaveBeenCalledWith({
      plain_description: 'Plain version of description.',
      plain_description_version: 'flash-lite:v1',
      plain_description_provenance: 'ai-generated',
    });
  });

  it('skips generation for short descriptions', async () => {
    await regeneratePlainDescription('acc-beliefs-001', 'Short', updateNode);
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(updateNode).toHaveBeenCalledWith({ plain_description: 'Short', plain_description_version: null, plain_description_provenance: null });
  });

  it('skips generation for deprecated nodes', async () => {
    await regeneratePlainDescription('acc-beliefs-001', '[DEPRECATED] Some old description text here', updateNode);
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(updateNode).toHaveBeenCalledWith({ plain_description: '[DEPRECATED] Some old description text here', plain_description_version: null, plain_description_provenance: null });
  });

  it('skips generation for empty descriptions', async () => {
    await regeneratePlainDescription('acc-beliefs-001', '', updateNode);
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(updateNode).toHaveBeenCalledWith({ plain_description: null, plain_description_version: null, plain_description_provenance: null });
  });

  it('handles generation failure gracefully', async () => {
    mockGenerateText.mockRejectedValue(new Error('API error'));
    await regeneratePlainDescription('acc-beliefs-001', 'A formal DOLCE description that is long enough', updateNode);
    expect(updateNode).not.toHaveBeenCalled();
  });

  it('trims whitespace from generated text', async () => {
    mockGenerateText.mockResolvedValue({ text: '  Padded text.  \n' });
    await regeneratePlainDescription('acc-beliefs-001', 'A formal DOLCE description that is long enough', updateNode);
    expect(updateNode).toHaveBeenCalledWith({
      plain_description: 'Padded text.',
      plain_description_version: 'flash-lite:v1',
      plain_description_provenance: 'ai-generated',
    });
  });
});

describe('triggerPovNodeRegeneration', () => {
  it('calls updatePovNode with correct pov and nodeId', async () => {
    mockGenerateText.mockResolvedValue({ text: 'Plain text.' });
    const updatePovNode = vi.fn();
    triggerPovNodeRegeneration('acc', 'acc-beliefs-001', 'A formal DOLCE description that is long enough', updatePovNode);
    await vi.waitFor(() => expect(updatePovNode).toHaveBeenCalled());
    expect(updatePovNode).toHaveBeenCalledWith('acc', 'acc-beliefs-001', {
      plain_description: 'Plain text.',
      plain_description_version: 'flash-lite:v1',
      plain_description_provenance: 'ai-generated',
    });
  });
});

describe('triggerSituationNodeRegeneration', () => {
  it('calls updateSituationNode with correct nodeId', async () => {
    mockGenerateText.mockResolvedValue({ text: 'Plain text.' });
    const updateSitNode = vi.fn();
    triggerSituationNodeRegeneration('sit-001', 'A formal DOLCE description that is long enough', updateSitNode);
    await vi.waitFor(() => expect(updateSitNode).toHaveBeenCalled());
    expect(updateSitNode).toHaveBeenCalledWith('sit-001', {
      plain_description: 'Plain text.',
      plain_description_version: 'flash-lite:v1',
      plain_description_provenance: 'ai-generated',
    });
  });
});

// t/1898: the UI half of t/1897: a hand-fixed plain description is never overwritten, and an overwrite is marked 'ai-generated'.
describe('plain_description_provenance (t/1898)', () => {
  const LONG = 'A formal DOLCE description that is long enough';
  beforeEach(() => { mockGenerateText.mockReset(); });

  it.each(['human-edited', 'agent-corrected'] as const)('%s is protected: no AI call and no update', async (provenance) => {
    const updateNode = vi.fn();
    await regeneratePlainDescription('acc-beliefs-001', LONG, updateNode, provenance);
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(updateNode).not.toHaveBeenCalled();
  });

  it.each(['human-edited', 'agent-corrected'] as const)('%s is protected even for a short or deprecated description', async (provenance) => {
    const updateNode = vi.fn();
    await regeneratePlainDescription('acc-beliefs-001', 'Short', updateNode, provenance);
    await regeneratePlainDescription('acc-beliefs-001', '[DEPRECATED] Some old description text here', updateNode, provenance);
    expect(updateNode).not.toHaveBeenCalled();
  });

  it.each([['ai-generated'], [null], [undefined]] as const)('%s is not protected: it regenerates and marks the result ai-generated', async (provenance) => {
    mockGenerateText.mockResolvedValue({ text: 'Fresh plain text.' });
    const updateNode = vi.fn();
    await regeneratePlainDescription('acc-beliefs-001', LONG, updateNode, provenance);
    expect(updateNode).toHaveBeenCalledWith({ plain_description: 'Fresh plain text.', plain_description_version: 'flash-lite:v1', plain_description_provenance: 'ai-generated' });
  });

  it('a failed generation leaves the node and its marker untouched', async () => {
    mockGenerateText.mockRejectedValue(new Error('API error'));
    const updateNode = vi.fn();
    await regeneratePlainDescription('acc-beliefs-001', LONG, updateNode, 'ai-generated');
    expect(updateNode).not.toHaveBeenCalled();
  });

  it('the automatic POV and situation triggers respect the marker too', async () => {
    const updatePovNode = vi.fn();
    const updateSitNode = vi.fn();
    triggerPovNodeRegeneration('acc', 'acc-beliefs-001', LONG, updatePovNode, 'human-edited');
    triggerSituationNodeRegeneration('sit-001', LONG, updateSitNode, 'agent-corrected');
    await Promise.resolve();
    expect(mockGenerateText).not.toHaveBeenCalled();
    expect(updatePovNode).not.toHaveBeenCalled();
    expect(updateSitNode).not.toHaveBeenCalled();
  });

  it('isProtectedPlainDescription and regenerateBlockedReason agree', () => {
    expect(isProtectedPlainDescription('human-edited')).toBe(true);
    expect(isProtectedPlainDescription('agent-corrected')).toBe(true);
    expect(isProtectedPlainDescription('ai-generated')).toBe(false);
    expect(isProtectedPlainDescription(null)).toBe(false);
    expect(isProtectedPlainDescription(undefined)).toBe(false);
    expect(regenerateBlockedReason('human-edited')).toMatch(/fixed by hand/);
    expect(regenerateBlockedReason('ai-generated')).toBeUndefined();
  });
});
