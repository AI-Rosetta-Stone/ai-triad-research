import Graph from 'graphology';
import lv from 'graphology-communities-louvain';
import { pathToFileURL } from 'node:url';
const { mulberry32 } = await import(pathToFileURL('C:/Users/jsnov/repos/ai-triad-research/.worktrees/lead-tools/operations/devops/cohesion/lib/partition-replay/partition-replay.mjs').href);
export default ({ nodes, edges, seed, resolution = 1 }) => {
  const g = new Graph({ type: 'undirected', multi: false, allowSelfLoops: false });
  for (const n of nodes) g.addNode(n);
  let any = false;
  for (const { a, b, weight } of edges) {
    if (a === b || !(weight > 0)) continue;
    any = true;
    if (g.hasEdge(a, b)) g.updateEdgeAttribute(a, b, 'weight', (w) => w + weight); else g.addEdge(a, b, { weight });
  }
  if (!any) return { communities: Object.fromEntries(nodes.map((n, i) => [n, i])), modularity: 0 };
  const r = lv.detailed(g, { rng: mulberry32(seed), resolution, getEdgeWeight: 'weight' });
  return { communities: r.communities, modularity: r.modularity };
};
