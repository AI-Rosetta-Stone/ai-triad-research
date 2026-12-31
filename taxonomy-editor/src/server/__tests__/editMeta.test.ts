import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { nodeContentHash, diffNodes, stampNodeAuthorship, changedFields } from '../storage/editMeta';
import { testingDescriptionHash } from '../../../../lib/debate/testingFigures';

vi.mock('../security/userContext', () => ({
  getCurrentUserId: () => 'test-user@example.com',
}));

function makeNode(id: string, label: string, extra?: Record<string, unknown>) {
  return { id, label, description: `desc-${id}`, ...extra };
}

describe('editMeta', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-16T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('nodeContentHash', () => {
    it('returns a 16-char hex string', () => {
      const hash = nodeContentHash(makeNode('a-1', 'Alpha'));
      expect(hash).toMatch(/^[0-9a-f]{16}$/);
    });

    it('produces the same hash for identical content', () => {
      const a = nodeContentHash(makeNode('a-1', 'Alpha'));
      const b = nodeContentHash(makeNode('a-1', 'Alpha'));
      expect(a).toBe(b);
    });

    it('produces different hashes for different content', () => {
      const a = nodeContentHash(makeNode('a-1', 'Alpha'));
      const b = nodeContentHash(makeNode('a-1', 'Beta'));
      expect(a).not.toBe(b);
    });

    it('ignores _edit_meta when hashing', () => {
      const base = makeNode('a-1', 'Alpha');
      const withMeta = {
        ...base,
        _edit_meta: { last_edited_by: 'someone', last_edited_at: '2026-01-01' },
      };
      expect(nodeContentHash(base)).toBe(nodeContentHash(withMeta));
    });

    it('ignores history fields when hashing', () => {
      const base = makeNode('a-1', 'Alpha');
      const withHistory = {
        ...base,
        confidence_history: [{ old: 0.5, new: 0.6 }],
        priority_history: [{ old: 1, new: 2 }],
      };
      expect(nodeContentHash(base)).toBe(nodeContentHash(withHistory));
    });
  });

  describe('diffNodes', () => {
    it('detects added nodes', () => {
      const old = [makeNode('a-1', 'Alpha')];
      const now = [makeNode('a-1', 'Alpha'), makeNode('a-2', 'Beta')];
      const diff = diffNodes(old, now);
      expect(diff.added).toEqual(['a-2']);
      expect(diff.modified).toEqual([]);
      expect(diff.deleted).toEqual([]);
    });

    it('detects deleted nodes', () => {
      const old = [makeNode('a-1', 'Alpha'), makeNode('a-2', 'Beta')];
      const now = [makeNode('a-1', 'Alpha')];
      const diff = diffNodes(old, now);
      expect(diff.deleted).toEqual(['a-2']);
      expect(diff.added).toEqual([]);
    });

    it('detects modified nodes', () => {
      const old = [makeNode('a-1', 'Alpha')];
      const now = [makeNode('a-1', 'Alpha Updated')];
      const diff = diffNodes(old, now);
      expect(diff.modified).toEqual(['a-1']);
      expect(diff.added).toEqual([]);
    });

    it('returns empty diff for identical arrays', () => {
      const nodes = [makeNode('a-1', 'Alpha'), makeNode('a-2', 'Beta')];
      const diff = diffNodes(nodes, [...nodes]);
      expect(diff.added).toEqual([]);
      expect(diff.modified).toEqual([]);
      expect(diff.deleted).toEqual([]);
    });
  });

  describe('stampNodeAuthorship', () => {
    it('stamps new nodes with created_by and last_edited_by', () => {
      const result = stampNodeAuthorship([], [makeNode('a-1', 'Alpha')]);
      expect(result[0]._edit_meta).toEqual({
        last_edited_by: 'web-editor',
        last_edited_at: '2026-06-16T12:00:00.000Z',
        created_by: 'web-editor',
        created_at: '2026-06-16T12:00:00.000Z',
      });
    });

    it('preserves created_by on modified nodes', () => {
      const old = [{
        ...makeNode('a-1', 'Alpha'),
        _edit_meta: {
          last_edited_by: 'original@test.com',
          last_edited_at: '2026-01-01T00:00:00Z',
          created_by: 'creator@test.com',
          created_at: '2025-12-01T00:00:00Z',
        },
      }];
      const now = [makeNode('a-1', 'Alpha Updated')];
      const result = stampNodeAuthorship(old, now);
      expect(result[0]._edit_meta!.created_by).toBe('web-editor');
      expect(result[0]._edit_meta!.created_at).toBe('2025-12-01T00:00:00Z');
      expect(result[0]._edit_meta!.last_edited_by).toBe('web-editor');
    });

    it('does not touch unchanged nodes', () => {
      const old = [makeNode('a-1', 'Alpha')];
      const now = [makeNode('a-1', 'Alpha')];
      const result = stampNodeAuthorship(old, now);
      expect(result[0]._edit_meta).toBeUndefined();
    });

    it('accepts an explicit userId override', () => {
      const result = stampNodeAuthorship([], [makeNode('a-1', 'A')], 'custom-user');
      expect(result[0]._edit_meta!.last_edited_by).toBe('web-editor');
      expect(result[0]._edit_meta!.created_by).toBe('web-editor');
    });

    it('t/910: an email-shaped principal leaves no @ and no name fragment in _edit_meta or _edit_history', () => {
      const old = [{
        ...makeNode('b-1', 'Beta'),
        _edit_meta: { last_edited_by: 'someone@example.com', last_edited_at: '2026-01-01T00:00:00Z', created_by: 'someone@example.com', created_at: '2025-12-01T00:00:00Z' },
        _edit_history: [{ user: 'someone@example.com', timestamp: '2026-01-01T00:00:00Z', fields_changed: ['label'] }],
      }];
      const next = [makeNode('a-1', 'Alpha'), makeNode('b-1', 'Beta changed')];
      const result = stampNodeAuthorship(old, next, 'someone@example.com');
      const text = JSON.stringify(result.map(n => ({ m: n._edit_meta, h: n._edit_history })));
      expect(text).not.toContain('@');
      expect(text).not.toContain('someone');
      expect(text).not.toContain('example');
      expect(result[0]._edit_meta).toMatchObject({ last_edited_by: 'web-editor', created_by: 'web-editor' });
    });

    it('t/910: the desktop principal stays _local', () => {
      const result = stampNodeAuthorship([], [makeNode('a-1', 'A')], '_local');
      expect(result[0]._edit_meta).toMatchObject({ last_edited_by: '_local', created_by: '_local' });
      expect(result[0]._edit_history![0].user).toBe('_local');
    });

    it('t/910: an unchanged node whose stamps carry an email (client round-trip or old data) is rewritten', () => {
      const stamped = {
        ...makeNode('a-1', 'Alpha'),
        _edit_meta: { last_edited_by: 'leak@example.com', last_edited_at: 't', created_by: 'leak@example.com', created_at: 't' },
        _edit_history: [{ user: 'leak@example.com', timestamp: 't', fields_changed: ['*'] }],
      };
      const result = stampNodeAuthorship([makeNode('a-1', 'Alpha')], [stamped]);
      expect(JSON.stringify(result[0])).not.toContain('leak');
      expect(result[0]._edit_meta).toMatchObject({ last_edited_by: 'web-editor', created_by: 'web-editor' });
    });

    it('t/910: known labels (_local, web-editor, admin) are kept as they are', () => {
      const stamped = { ...makeNode('a-1', 'A'), _edit_meta: { last_edited_by: 'admin', last_edited_at: 't', created_by: '_local', created_at: 't' } };
      const result = stampNodeAuthorship([makeNode('a-1', 'A')], [stamped]);
      expect(result[0]._edit_meta).toMatchObject({ last_edited_by: 'admin', created_by: '_local' });
    });

    it('appends edit history for new nodes with wildcard fields', () => {
      const result = stampNodeAuthorship([], [makeNode('a-1', 'Alpha')]);
      expect(result[0]._edit_history).toHaveLength(1);
      expect(result[0]._edit_history![0]).toEqual({
        user: 'web-editor',
        timestamp: '2026-06-16T12:00:00.000Z',
        fields_changed: ['*'],
      });
    });

    it('appends edit history with changed field names for modified nodes', () => {
      const old = [makeNode('a-1', 'Alpha')];
      const now = [makeNode('a-1', 'Alpha Updated', { description: 'new desc' })];
      const result = stampNodeAuthorship(old, now);
      expect(result[0]._edit_history).toHaveLength(1);
      expect(result[0]._edit_history![0].fields_changed).toContain('label');
      expect(result[0]._edit_history![0].fields_changed).toContain('description');
    });

    it('preserves and appends to existing edit history', () => {
      const existingHistory = [
        { user: 'prev@test.com', timestamp: '2026-01-01T00:00:00Z', fields_changed: ['label'] },
      ];
      const old = [{ ...makeNode('a-1', 'Alpha'), _edit_history: existingHistory }];
      const now = [makeNode('a-1', 'Alpha Updated')];
      const result = stampNodeAuthorship(old, now);
      expect(result[0]._edit_history).toHaveLength(2);
      expect(result[0]._edit_history![0].user).toBe('web-editor');
      expect(result[0]._edit_history![1].user).toBe('web-editor');
    });

    it('caps edit history at 50 entries', () => {
      const existingHistory = Array.from({ length: 50 }, (_, i) => ({
        user: `user-${i}@test.com`,
        timestamp: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
        fields_changed: ['label'],
      }));
      const old = [{ ...makeNode('a-1', 'Alpha'), _edit_history: existingHistory }];
      const now = [makeNode('a-1', 'Alpha Updated')];
      const result = stampNodeAuthorship(old, now);
      expect(result[0]._edit_history).toHaveLength(50);
      expect(result[0]._edit_history![0].user).toBe('web-editor');
      expect(result[0]._edit_history![49].user).toBe('web-editor');
    });

    // t/828 / p/78#5: unchanged nodes whose incoming payload dropped the stamps
    // must keep the metadata already on disk (else a re-save strips prior history).
    it('preserves disk _edit_meta/_edit_history for an unchanged node missing them in the payload', () => {
      const meta = { last_edited_by: '_local', last_edited_at: '2026-01-01T00:00:00Z' };
      const history = [{ user: '_local', timestamp: '2026-01-01T00:00:00Z', fields_changed: ['label'] }];
      const old = [{ ...makeNode('a-1', 'Alpha'), _edit_meta: meta, _edit_history: history }];
      const now = [makeNode('a-1', 'Alpha')]; // same content, no stamps round-tripped
      const result = stampNodeAuthorship(old, now);
      expect(result[0]._edit_meta).toEqual(meta);
      expect(result[0]._edit_history).toEqual(history);
    });

    it('keeps payload stamps for an unchanged node that did round-trip them', () => {
      const meta = { last_edited_by: '_local', last_edited_at: '2026-01-01T00:00:00Z' };
      const history = [{ user: '_local', timestamp: '2026-01-01T00:00:00Z', fields_changed: ['label'] }];
      const old = [{ ...makeNode('a-1', 'Alpha'), _edit_meta: meta, _edit_history: history }];
      const now = [{ ...makeNode('a-1', 'Alpha'), _edit_meta: meta, _edit_history: history }];
      const result = stampNodeAuthorship(old, now);
      expect(result[0]._edit_history).toEqual(history);
    });

    it('repeated saves without round-tripping stamps do not strip history', () => {
      // Save 1: a-1 is edited → stamped with history.
      const disk0 = [makeNode('a-1', 'Alpha')];
      const save1Payload = [makeNode('a-1', 'Alpha Updated')];
      const afterSave1 = stampNodeAuthorship(disk0, save1Payload);
      expect(afterSave1[0]._edit_history).toHaveLength(1);

      // Saves 2 & 3: renderer re-sends the same node WITHOUT the stamps. Content
      // matches disk → "unchanged" → must NOT lose the history from save 1.
      const afterSave2 = stampNodeAuthorship(afterSave1, [makeNode('a-1', 'Alpha Updated')]);
      expect(afterSave2[0]._edit_history).toHaveLength(1);
      const afterSave3 = stampNodeAuthorship(afterSave2, [makeNode('a-1', 'Alpha Updated')]);
      expect(afterSave3[0]._edit_history).toHaveLength(1);
      expect(afterSave3[0]._edit_meta!.last_edited_by).toBe('web-editor');
    });
  });

  // t/3711: the page keeps the copy it loaded; it does not have the stamps the server or desktop added when it wrote.
  describe.each([['desktop', '_local', '_local'], ['web', 'someone@example.com', 'web-editor']])('t/3711: two saves from one loaded copy (%s)', (_shape, userId, label) => {
    const created = { last_edited_by: label, last_edited_at: '2026-01-01T00:00:00Z', created_by: label, created_at: '2026-01-01T00:00:00Z' };
    const first = { user: label, timestamp: '2026-01-01T00:00:00Z', fields_changed: ['*'] };
    const stored = () => ['a-1', 'a-2'].map(id => ({ ...makeNode(id, 'Alpha'), _edit_meta: { ...created }, _edit_history: [{ ...first }] }));

    it('keeps both entries and the original author and date when the same item is changed twice', () => {
      const page = stored();
      const disk1 = stampNodeAuthorship(stored(), [{ ...page[0], label: 'One' }, page[1]], userId);
      vi.setSystemTime(new Date('2026-06-16T13:00:00Z'));
      const disk2 = stampNodeAuthorship(disk1, [{ ...page[0], label: 'Two' }, page[1]], userId);

      expect(disk2[0]._edit_history!.map(h => h.timestamp)).toEqual(['2026-01-01T00:00:00Z', '2026-06-16T12:00:00.000Z', '2026-06-16T13:00:00.000Z']);
      expect(disk2[0]._edit_meta).toMatchObject({ created_by: label, created_at: '2026-01-01T00:00:00Z', last_edited_at: '2026-06-16T13:00:00.000Z' });
    });

    it('keeps the entry of an item changed in the first save and untouched in the second', () => {
      const page = stored();
      const disk1 = stampNodeAuthorship(stored(), [{ ...page[0], label: 'One' }, page[1]], userId);
      const disk2 = stampNodeAuthorship(disk1, [{ ...page[0], label: 'One' }, { ...page[1], label: 'Other' }], userId);

      expect(disk2[0]._edit_history).toEqual(disk1[0]._edit_history);
      expect(disk2[0]._edit_history).toHaveLength(2);
      expect(disk2[0]._edit_meta).toEqual(disk1[0]._edit_meta);
      expect(disk2[1]._edit_history).toHaveLength(2);
    });

    it('a new item with no stamps keeps both entries over two saves from a copy that never had them', () => {
      const page = makeNode('a-3', 'New');
      const disk1 = stampNodeAuthorship([], [page], userId);
      vi.setSystemTime(new Date('2026-06-16T13:00:00Z'));
      const disk2 = stampNodeAuthorship(disk1, [{ ...page, label: 'Newer' }], userId);

      expect(disk2[0]._edit_history).toHaveLength(2);
      expect(disk2[0]._edit_meta!.created_at).toBe('2026-06-16T12:00:00.000Z');
    });

    it('a moved item (new id) keeps the history the page holds', () => {
      const moved = { ...stored()[0], id: 'b-1' };
      const result = stampNodeAuthorship(stored(), [moved], userId);

      expect(result[0]._edit_history!.map(h => h.fields_changed)).toEqual([['*'], ['*']]);
      expect(result[0]._edit_history![0].timestamp).toBe('2026-01-01T00:00:00Z');
    });
  });

  describe('changedFields', () => {
    it('detects changed scalar fields', () => {
      const old = makeNode('a-1', 'Alpha');
      const now = makeNode('a-1', 'Beta');
      expect(changedFields(old, now)).toEqual(['label']);
    });

    it('detects multiple changed fields', () => {
      const old = makeNode('a-1', 'Alpha');
      const now = { ...makeNode('a-1', 'Beta'), description: 'changed' };
      expect(changedFields(old, now)).toEqual(['description', 'label']);
    });

    it('detects added fields', () => {
      const old = makeNode('a-1', 'Alpha');
      const now = { ...makeNode('a-1', 'Alpha'), debate_refs: ['d-1'] };
      expect(changedFields(old, now)).toEqual(['debate_refs']);
    });

    it('returns empty for identical nodes', () => {
      const node = makeNode('a-1', 'Alpha');
      expect(changedFields(node, { ...node })).toEqual([]);
    });

    it('excludes _edit_meta and history fields', () => {
      const old = makeNode('a-1', 'Alpha');
      const now = {
        ...makeNode('a-1', 'Alpha'),
        _edit_meta: { last_edited_by: 'x', last_edited_at: 'y' },
        _edit_history: [{ user: 'x', timestamp: 'y', fields_changed: [] }],
        confidence_history: [{ old: 0.5, new: 0.6 }],
      };
      expect(changedFields(old, now)).toEqual([]);
    });

    it('excludes description_history and label_history', () => {
      const old = makeNode('a-1', 'Alpha');
      const now = {
        ...makeNode('a-1', 'Alpha'),
        description_history: [{ date: '2026-06-16', value: 'x', source: 'interactive' }],
        label_history: [{ date: '2026-06-16', value: 'y', source: 'interactive' }],
      };
      expect(changedFields(old, now)).toEqual([]);
    });
  });

  describe('stampNodeAuthorship — reflection source (t/863)', () => {
    it('copies debate_reflection source from description_history to _edit_history', () => {
      const old = [makeNode('a-1', 'Alpha')];
      const now = [{
        ...makeNode('a-1', 'Alpha Updated'),
        description_history: [
          { date: '2026-06-16', previous: 'Alpha', value: 'Alpha Updated', source: 'debate_reflection', debate_id: 'deb-123', reason: 'Rationale from debate' },
        ],
      }];
      const result = stampNodeAuthorship(old, now);
      const entry = result[0]._edit_history![0];
      expect(entry.source).toBe('debate_reflection');
      expect(entry.debate_id).toBe('deb-123');
      expect(entry.reason).toBe('Rationale from debate');
    });

    it('copies batch_audit source from label_history to _edit_history', () => {
      const old = [makeNode('a-1', 'Alpha')];
      const now = [{
        ...makeNode('a-1', 'Beta'),
        label_history: [
          { date: '2026-06-16', previous: 'Alpha', value: 'Beta', source: 'batch_audit', reason: 'Audit fix' },
        ],
      }];
      const result = stampNodeAuthorship(old, now);
      const entry = result[0]._edit_history![0];
      expect(entry.source).toBe('batch_audit');
      expect(entry.reason).toBe('Audit fix');
      expect(entry.debate_id).toBeUndefined();
    });

    it('does not add source fields for interactive edits', () => {
      const old = [makeNode('a-1', 'Alpha')];
      const now = [{
        ...makeNode('a-1', 'Alpha Updated'),
        description_history: [
          { date: '2026-06-16', previous: 'Alpha', value: 'Alpha Updated', source: 'interactive' },
        ],
      }];
      const result = stampNodeAuthorship(old, now);
      const entry = result[0]._edit_history![0];
      expect(entry.source).toBeUndefined();
      expect(entry.debate_id).toBeUndefined();
      expect(entry.reason).toBeUndefined();
    });

    it('does not add source fields when no text history exists', () => {
      const old = [makeNode('a-1', 'Alpha')];
      const now = [makeNode('a-1', 'Alpha Updated')];
      const result = stampNodeAuthorship(old, now);
      const entry = result[0]._edit_history![0];
      expect(entry.source).toBeUndefined();
      expect(entry.reason).toBeUndefined();
    });

    it('prefers description_history over label_history when both exist', () => {
      const old = [makeNode('a-1', 'Alpha')];
      const now = [{
        ...makeNode('a-1', 'Beta'),
        description: 'new desc',
        description_history: [
          { date: '2026-06-16', value: 'new desc', source: 'debate_reflection', debate_id: 'deb-desc', reason: 'Description reason' },
        ],
        label_history: [
          { date: '2026-06-16', value: 'Beta', source: 'debate_reflection', debate_id: 'deb-label', reason: 'Label reason' },
        ],
      }];
      const result = stampNodeAuthorship(old, now);
      const entry = result[0]._edit_history![0];
      expect(entry.debate_id).toBe('deb-desc');
      expect(entry.reason).toBe('Description reason');
    });

    it('falls back to label_history when description_history is absent', () => {
      const old = [makeNode('a-1', 'Alpha')];
      const now = [{
        ...makeNode('a-1', 'Beta'),
        label_history: [
          { date: '2026-06-16', value: 'Beta', source: 'debate_reflection', debate_id: 'deb-lbl', reason: 'Label reason' },
        ],
      }];
      const result = stampNodeAuthorship(old, now);
      const entry = result[0]._edit_history![0];
      expect(entry.debate_id).toBe('deb-lbl');
      expect(entry.reason).toBe('Label reason');
    });
  });

  // t/3955 (TL t/3955#4 cond 2): stampNodeAuthorship runs on every web PUT and desktop IPC save. A tagged
  // node must come out with its one-element pov_tags still an array, through both of its branches.
  describe('stampNodeAuthorship — pov_tags round-trip (t/3955)', () => {
    it('preserves pov_tags on an UNCHANGED node (restoreUnchangedStamps branch)', () => {
      const old = makeNode('skp-beliefs-001', 'Same', { pov_tags: ['critical'], _edit_meta: { last_edited_by: 'a', last_edited_at: 't', created_by: 'a', created_at: 't' } });
      const incoming = makeNode('skp-beliefs-001', 'Same', { pov_tags: ['critical'] });
      const [out] = stampNodeAuthorship([old], [incoming]);
      expect(out.pov_tags).toEqual(['critical']);
      expect(out._edit_meta).toBeDefined(); // the stamp was restored, and the tags rode along
    });

    it('preserves pov_tags on a MODIFIED node, and a tag-only edit counts as a modification', () => {
      const old = makeNode('skp-beliefs-001', 'Same', { pov_tags: ['critical'] });
      const incoming = makeNode('skp-beliefs-001', 'Same', { pov_tags: ['critical', 'institutional'] });
      const [out] = stampNodeAuthorship([old], [incoming]);
      expect(out.pov_tags).toEqual(['critical', 'institutional']);
      expect(out._edit_history?.at(-1)?.fields_changed).toContain('pov_tags');
    });
  });

  describe('stampNodeAuthorship — testing figures (t/3574)', () => {
    type Attrs = { testing_figures?: { computed_at: string; current_wording: { since: string | null }; description_hash: string } };
    const item = (description: string, extra?: Record<string, unknown>) => makeNode('saf-beliefs-001', 'Same', { category: 'Beliefs', description, ...extra });
    const figuresOf = (node: unknown) => (node as { graph_attributes?: Attrs }).graph_attributes?.testing_figures;
    const save = (old: unknown, next: unknown) => stampNodeAuthorship([old as never], [next as never])[0];
    /** An item as the server last stored it: figures current for 'first wording'. */
    const stored = () => save(item('an earlier one'), item('first wording'));

    it.each(['Beliefs', 'Desires', 'Intentions'])('stores figures on an added %s item', (category) => {
      const [out] = stampNodeAuthorship([], [item('new', { category })]);
      expect(figuresOf(out)).toMatchObject({ computed_at: '2026-06-16T12:00:00.000Z', description_hash: testingDescriptionHash('new') });
    });

    it('recomputes them when the text changes, without touching the payload it was given', () => {
      const old = stored();
      const incoming = item('second wording', { graph_attributes: { ...(old.graph_attributes as object) } });
      const out = save(old, incoming);
      expect(figuresOf(out)?.description_hash).toBe(testingDescriptionHash('second wording'));
      expect(figuresOf(incoming)?.description_hash).toBe(testingDescriptionHash('first wording'));
    });

    it('leaves a situation and an unchanged item without figures as they are', () => {
      expect(figuresOf(save(item('a'), item('b', { category: undefined })))).toBeUndefined();
      expect(figuresOf(save(item('a'), item('a')))).toBeUndefined();
    });

    it('keeps the stored figures when a client that does not have them saves the item unchanged', () => {
      const old = stored();
      const out = save(old, item('first wording'));
      expect(figuresOf(out)).toEqual(figuresOf(old));
    });

    it('saves an unchanged item whose debate record has no list, keeping its figures and recording a WARN (t/3577)', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const attrs = stored().graph_attributes as object;
      const old = item('first wording', { graph_attributes: { ...attrs, debate_tested: {} } });
      const out = save(old, item('first wording', { graph_attributes: { debate_tested: {} } }));
      expect(figuresOf(out)).toEqual(figuresOf(old));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('kept unchecked for saf-beliefs-001'), 'TypeError');
      warn.mockRestore();
    });

    it('saves an item whose history is malformed, without figures, and records a WARN', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const out = save(item('a'), item('b', { description_history: 'not a list' }));
      expect(out.description).toBe('b');
      expect(out._edit_meta).toBeDefined();
      expect(figuresOf(out)).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('saf-beliefs-001'), 'TypeError');
      warn.mockRestore();
    });
  });

  describe('changes inside nested fields (t/3576)', () => {
    it('does not count a new computed_at on otherwise identical testing figures, and keeps the stored one', () => {
      const figures = (computed_at: string, entries_counted = 0) => ({
        graph_attributes: { testing_figures: { computed_at, entries_counted, description_hash: testingDescriptionHash('') } },
      });
      const old = [makeNode('a', 'A', figures('2026-01-01T00:00:00.000Z'))];

      const same = stampNodeAuthorship(old, [makeNode('a', 'A', figures('2026-02-02T00:00:00.000Z'))]);
      expect(same[0]._edit_meta).toBeUndefined();
      expect(same[0]).toMatchObject(figures('2026-01-01T00:00:00.000Z'));

      const changed = stampNodeAuthorship(old, [makeNode('a', 'A', figures('2026-02-02T00:00:00.000Z', 1))]);
      expect(changed[0]._edit_meta).toBeDefined();
    });

    const sit = (belief: string, extra?: Record<string, unknown>) =>
      makeNode('sit-001', 'S', { interpretations: { accelerationist: { belief, desire: 'd' } }, ...extra });

    it('counts a change at any depth as a change', () => {
      expect(diffNodes([sit('one')], [sit('two')]).modified).toEqual(['sit-001']);
      const tagged = (n: number) => makeNode('a-1', 'A', { graph_attributes: { debate_tested: { attacks: [{ n }] } } });
      expect(diffNodes([tagged(1)], [tagged(2)]).modified).toEqual(['a-1']);
    });

    it('does not count a different key order as a change', () => {
      const a = sit('one');
      const b = { interpretations: { accelerationist: { desire: 'd', belief: 'one' } }, description: a.description, label: 'S', id: 'sit-001' };
      expect(diffNodes([a], [b])).toEqual({ added: [], modified: [], deleted: [] });
      expect(changedFields(a, b)).toEqual([]);
    });

    it('stamps the item and names the field', () => {
      const [out] = stampNodeAuthorship([sit('one')], [sit('two')]) as Array<{ _edit_meta?: unknown; _edit_history?: Array<{ fields_changed: string[] }> }>;
      expect(out._edit_meta).toBeDefined();
      expect(out._edit_history?.at(-1)?.fields_changed).toEqual(['interpretations']);
    });
  });
});
