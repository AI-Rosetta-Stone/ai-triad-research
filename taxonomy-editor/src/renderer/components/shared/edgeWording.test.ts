// t/1189 (Design p/25#508): Simple says link, Advanced keeps edge.
import { describe, it, expect } from 'vitest';
import { edgeWording } from './edgeWording';

describe('edgeWording (t/1189)', () => {
  it('Simple: link wording on the first-reader strings', () => {
    const w = edgeWording(false);
    expect(w.selectToView).toBe('Select a link to view details');
    expect(w.noContradicting).toBe('No contradicting links found');
    expect(w.detailTitle).toBe('Link Detail');
    expect(w.relatedTitle).toBe('Related links');
    expect(w.expandRelated).toBe('Expand Related links');
    expect(`${w.weightHint} ${w.confidenceHint}`).not.toMatch(/\bedge/i);
  });

  it('Advanced: keeps edge', () => {
    const w = edgeWording(true);
    expect(w.selectToView).toBe('Select an edge to view details');
    expect(w.noContradicting).toBe('No contradiction edges found');
    expect(w.detailTitle).toBe('Edge Detail');
    expect(w.relatedTitle).toBe('Related Edges');
    expect(w.expandRelated).toBe('Expand Related Edges');
  });
});
