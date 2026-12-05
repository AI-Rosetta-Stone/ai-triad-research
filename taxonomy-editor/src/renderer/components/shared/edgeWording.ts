// t/1189 (Design, p/25#508): in the Simple view a first-reader screen says "link" for what the research data
// calls an edge; the Advanced view keeps "edge". The Edge Browser tab, the debate-diagnostics panels and the
// Analysis filter are Advanced tools and keep "edge" in both views, so they do not use this.
import { usePreferencesStore } from '../../store/preferencesStore';

export interface EdgeWording {
  selectToView: string;
  noContradicting: string;
  detailTitle: string;
  expandDetail: string;
  relatedTitle: string;
  expandRelated: string;
  weightHint: string;
  confidenceHint: string;
}

export function edgeWording(advanced: boolean): EdgeWording {
  if (advanced) {
    return {
      selectToView: 'Select an edge to view details',
      noContradicting: 'No contradiction edges found',
      detailTitle: 'Edge Detail',
      expandDetail: 'Expand Edge Detail',
      relatedTitle: 'Related Edges',
      expandRelated: 'Expand Related Edges',
      weightHint: "Weight: how strongly this edge relationship is asserted — a measure of the logical or rhetorical force connecting source to target node within the POV camp's argument structure.",
      confidenceHint: "Confidence: how certain the annotator/system is that this edge is correct — reflects evidentiary support or annotation reliability, not the claim's truth.",
    };
  }
  return {
    selectToView: 'Select a link to view details',
    noContradicting: 'No contradicting links found',
    detailTitle: 'Link Detail',
    expandDetail: 'Expand Link Detail',
    relatedTitle: 'Related links',
    expandRelated: 'Expand Related links',
    weightHint: "Weight: how strongly this link is asserted — a measure of the logical or rhetorical force connecting one item to another within a perspective's argument structure.",
    confidenceHint: "Confidence: how certain the annotator/system is that this link is correct — reflects evidentiary support or annotation reliability, not the claim's truth.",
  };
}

export function useEdgeWording(): EdgeWording {
  return edgeWording(usePreferencesStore(s => s.viewMode) === 'advanced');
}
