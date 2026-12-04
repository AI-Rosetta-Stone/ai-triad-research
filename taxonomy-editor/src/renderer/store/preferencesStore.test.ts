import { describe, it, expect, beforeEach, vi } from 'vitest';
import { usePreferencesStore, resetAnonymousSkipLoggedForTests } from './preferencesStore';

const mockGetPreferences = vi.fn();
const mockSetPreferences = vi.fn();
const mockCheckAnonymous = vi.fn();
const mockRecord = vi.fn();
vi.mock('@bridge', () => ({
  api: {
    getPreferences: (...args: unknown[]) => mockGetPreferences(...args),
    setPreferences: (...args: unknown[]) => mockSetPreferences(...args),
    checkAnonymousSession: (...args: unknown[]) => mockCheckAnonymous(...args),
  },
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord }) }));

describe('preferencesStore', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ viewMode: 'simple', nodeDetailTabGroup: 'what', nodeDetailTabGroupTouched: false });
    mockGetPreferences.mockReset();
    mockSetPreferences.mockReset();
    mockCheckAnonymous.mockReset();
    mockCheckAnonymous.mockResolvedValue(false);
    mockRecord.mockReset();
    resetAnonymousSkipLoggedForTests();
  });

  describe('viewMode (the rail control)', () => {
    it('setViewMode updates the store and persists it', async () => {
      mockSetPreferences.mockResolvedValue(undefined);
      await usePreferencesStore.getState().setViewMode('advanced');
      expect(usePreferencesStore.getState().viewMode).toBe('advanced');
      expect(mockSetPreferences).toHaveBeenCalledWith({ viewMode: 'advanced', nodeDetailTabGroup: 'what' });
    });

    it('hydrate() reads the persisted viewMode', async () => {
      mockGetPreferences.mockResolvedValue({ viewMode: 'advanced' });
      await usePreferencesStore.getState().hydrate();
      expect(usePreferencesStore.getState().viewMode).toBe('advanced');
    });
  });

  // t/4826: the What/Why/How tab-group filter is panel-wide (not per-node) and independent of
  // viewMode — it never reads or writes it, and the rail never changes it.
  describe('nodeDetailTabGroup (t/4826)', () => {
    it('defaults to "what"', () => {
      expect(usePreferencesStore.getState().nodeDetailTabGroup).toBe('what');
    });

    it('setNodeDetailTabGroup updates the store and persists it alongside viewMode', async () => {
      mockSetPreferences.mockResolvedValue(undefined);
      await usePreferencesStore.getState().setNodeDetailTabGroup('why');
      expect(usePreferencesStore.getState().nodeDetailTabGroup).toBe('why');
      expect(mockSetPreferences).toHaveBeenCalledWith({ viewMode: 'simple', nodeDetailTabGroup: 'why' });
    });

    it('setViewMode never changes the tab group', async () => {
      mockSetPreferences.mockResolvedValue(undefined);
      await usePreferencesStore.getState().setNodeDetailTabGroup('how');
      await usePreferencesStore.getState().setViewMode('advanced');
      expect(usePreferencesStore.getState().nodeDetailTabGroup).toBe('how');
    });

    it('setNodeDetailTabGroup never changes viewMode', async () => {
      mockSetPreferences.mockResolvedValue(undefined);
      await usePreferencesStore.getState().setViewMode('advanced');
      await usePreferencesStore.getState().setNodeDetailTabGroup('why');
      expect(usePreferencesStore.getState().viewMode).toBe('advanced');
    });

    it('hydrate() reads a valid persisted tab group', async () => {
      mockGetPreferences.mockResolvedValue({ viewMode: 'simple', nodeDetailTabGroup: 'how' });
      await usePreferencesStore.getState().hydrate();
      expect(usePreferencesStore.getState().nodeDetailTabGroup).toBe('how');
    });

    it('hydrate() ignores an invalid persisted tab group rather than crashing', async () => {
      mockGetPreferences.mockResolvedValue({ viewMode: 'simple', nodeDetailTabGroup: 'garbage' });
      await usePreferencesStore.getState().hydrate();
      expect(usePreferencesStore.getState().nodeDetailTabGroup).toBe('what'); // untouched default
    });

    it('hydrate() resolving after the reader picked a tab group does not overwrite that choice (t/4574#11 race)', async () => {
      let resolvePrefs: (v: unknown) => void = () => {};
      mockGetPreferences.mockReturnValue(new Promise(r => { resolvePrefs = r; }));
      mockSetPreferences.mockResolvedValue(undefined);
      const pending = usePreferencesStore.getState().hydrate();
      await usePreferencesStore.getState().setNodeDetailTabGroup('why');
      resolvePrefs({ viewMode: 'simple', nodeDetailTabGroup: 'how' });
      await pending;
      expect(usePreferencesStore.getState().nodeDetailTabGroup).toBe('why');
    });

    it('hydrate() with no persisted tab group leaves the default untouched', async () => {
      mockGetPreferences.mockResolvedValue({ viewMode: 'simple' });
      await usePreferencesStore.getState().hydrate();
      expect(usePreferencesStore.getState().nodeDetailTabGroup).toBe('what');
    });
  });
});

// t/1172: an anonymous reader cannot save preferences (the server answers PUT /api/preferences with 403), so no
// PUT is sent, the choice still applies for the visit, and one WARN says why.
describe('preferencesStore for an anonymous reader (t/1172)', () => {
  it('setViewMode applies the choice but sends no PUT, and logs one WARN across repeated calls', async () => {
    mockCheckAnonymous.mockResolvedValue(true);
    await usePreferencesStore.getState().setViewMode('advanced');
    await usePreferencesStore.getState().setViewMode('simple');
    expect(usePreferencesStore.getState().viewMode).toBe('simple');
    expect(mockSetPreferences).not.toHaveBeenCalled();
    const warns = mockRecord.mock.calls.filter(([e]) => e.level === 'warn' && /anonymous/.test(e.message));
    expect(warns).toHaveLength(1);
  });

  it('setNodeDetailTabGroup sends no PUT for an anonymous reader either', async () => {
    mockCheckAnonymous.mockResolvedValue(true);
    await usePreferencesStore.getState().setNodeDetailTabGroup('why');
    expect(usePreferencesStore.getState().nodeDetailTabGroup).toBe('why');
    expect(mockSetPreferences).not.toHaveBeenCalled();
  });

  it('a signed-in reader still persists', async () => {
    mockCheckAnonymous.mockResolvedValue(false);
    mockSetPreferences.mockResolvedValue(undefined);
    await usePreferencesStore.getState().setViewMode('advanced');
    expect(mockSetPreferences).toHaveBeenCalledTimes(1);
  });
});
