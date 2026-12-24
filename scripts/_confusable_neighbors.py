"""Confusable neighbors of each camp node, computed from the taxonomy in hand (t/3123).

The algorithm of t/555 (research/comp-linguist/archive/_get_confusable_neighbors.py): TF-IDF cosine similarity of
description plus assumptions (weight 0.6), and graph proximity (weight 0.4): 1.0 for the same camp and BDI category,
plus 0.25 for the same parent. No model call and no embeddings, which the corpus exists to correct.
"""
import sys

TOP_N = 4


def _text(node):
    assumes = (node.get('graph_attributes') or {}).get('assumes') or node.get('assumes') or []
    if isinstance(assumes, list):
        assumes = ' '.join(str(a) for a in assumes)
    return f"{node.get('description', '')} {assumes}".strip()


def confusable_neighbors(nodes, top_n=TOP_N):
    """nodes: id -> node. Returns id -> list of {node_id, label, blended_score}, best first."""
    import numpy as np
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics.pairwise import cosine_similarity

    ids = sorted(nodes)
    content = np.zeros((len(ids), len(ids)))
    try:
        matrix = TfidfVectorizer(max_features=10000, ngram_range=(1, 2), min_df=2, stop_words='english',
                                 sublinear_tf=True).fit_transform([_text(nodes[i]) for i in ids])
        content = cosine_similarity(matrix)
    except ValueError as e:  # no term is shared by two nodes
        print(f'WARN: no text similarity for confusable neighbors ({e}); ranking on graph proximity alone.', file=sys.stderr)

    camp = np.array([i.split('-')[0] for i in ids])
    category = np.array([str(nodes[i].get('category', '')) for i in ids])
    parent = np.array([str(nodes[i].get('parent_id') or '') for i in ids])
    graph = ((camp[:, None] == camp[None, :]) & (category[:, None] == category[None, :])) * 1.0
    graph += ((parent[:, None] == parent[None, :]) & (parent[:, None] != '')) * 0.25
    blended = content * 0.6 + graph * 0.4
    np.fill_diagonal(blended, 0.0)

    result = {}
    for row, node_id in enumerate(ids):
        best = np.argsort(-blended[row], kind='stable')[:top_n]
        result[node_id] = [{'node_id': ids[j], 'label': nodes[ids[j]].get('label', ''),
                            'blended_score': round(float(blended[row, j]), 4)} for j in best if blended[row, j] > 0]
    alone = sum(1 for n in result.values() if not n)
    if alone:
        print(f'WARN: {alone} of {len(result)} nodes have no confusable neighbor.', file=sys.stderr)
    return result
