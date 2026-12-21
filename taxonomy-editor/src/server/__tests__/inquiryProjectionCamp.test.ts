// t/999: the community/draft inquiry projection keeps camp-keyed record fields (nodesByCamp, campCoverage).
import { describe, it, expect } from 'vitest';
import { projectInquiryFields } from '../community/inquiryProjection.js';
import { makeValidResult } from '../../../../lib/inquiry/__fixtures__/validResult.js';

type Grounding = { nodesByCamp: Record<string, Array<Record<string, unknown>>>; campCoverage?: Record<string, unknown> };
const groundingOf = (v: unknown) => (v as { grounding: Grounding }).grounding;

describe('projectInquiryFields: camp-keyed record fields (t/999)', () => {
  it('keeps node ids, labels and camps under nodesByCamp.<camp>[]', () => {
    const projected = projectInquiryFields(makeValidResult(), 'community', '', new Set(['acc', 'saf', 'skp', 'cc']));
    expect(groundingOf(projected).nodesByCamp.skp).toEqual([
      { nodeId: 'skp-beliefs-029', label: 'Precaution under uncertainty', camp: 'skp' },
    ]);
  });

  it('keeps every camp and keeps campCoverage fields under each camp', () => {
    const r = makeValidResult();
    const g = r.grounding as Record<string, unknown>;
    g.nodesByCamp = {
      acc: [{ nodeId: 'acc-beliefs-001', label: 'A', camp: 'acc' }],
      saf: [{ nodeId: 'saf-beliefs-002', label: 'S', camp: 'saf' }],
      cc: [],
    };
    g.campCoverage = { acc: { bestRawScore: 0.3, lowCoverage: true } };
    const out = groundingOf(projectInquiryFields(r, 'community', '', new Set(['acc', 'saf', 'skp', 'cc'])));
    expect(out.nodesByCamp.acc).toEqual([{ nodeId: 'acc-beliefs-001', label: 'A', camp: 'acc' }]);
    expect(out.nodesByCamp.saf[0]?.nodeId).toBe('saf-beliefs-002');
    expect(out.nodesByCamp.cc).toEqual([]);
    expect(out.campCoverage).toEqual({ acc: { bestRawScore: 0.3, lowCoverage: true } });
  });

  it('still honours the surface: public-share drops nodeId but keeps label and camp', () => {
    const out = groundingOf(projectInquiryFields(makeValidResult(), 'public-share', '', new Set(['acc', 'saf', 'skp', 'cc'])));
    expect(out.nodesByCamp.skp).toEqual([{ label: 'Precaution under uncertainty', camp: 'skp' }]);
  });

  it('throws on an unknown camp key instead of projecting {}', () => {
    const r = makeValidResult();
    (r.grounding as Record<string, unknown>).nodesByCamp = { zzz: [{ nodeId: 'x', label: 'y', camp: 'skp' }] };
    expect(() => projectInquiryFields(r, 'community', '', new Set(['acc', 'saf', 'skp', 'cc']))).toThrow(/unknown camp key "zzz"/);
  });

  it('drops an unclassified field inside a camp node', () => {
    const r = makeValidResult();
    (r.grounding as Record<string, unknown>).nodesByCamp = { skp: [{ nodeId: 'x', label: 'y', camp: 'skp', secret: 'z' }] };
    expect(groundingOf(projectInquiryFields(r, 'community', '', new Set(['acc', 'saf', 'skp', 'cc']))).nodesByCamp.skp).toEqual([{ nodeId: 'x', label: 'y', camp: 'skp' }]);
  });
});
