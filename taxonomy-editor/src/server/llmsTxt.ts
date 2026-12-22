// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1143: static /llms.txt body (llms.txt convention — https://llmstxt.org).
// Served by GET /llms.txt so IDE agents / AI tools get structured context about
// the app instead of parsing raw SPA HTML. Kept as a compiled module (not a
// loose .txt) so it's always present in the bundle regardless of deployment.
import { PRODUCT_NAME } from '../../../lib/electron-shared/productName.js'; // t/2761, D-232: the product is named once

const LLMS_TXT_TEMPLATE = `# ${PRODUCT_NAME} — Taxonomy Editor

> A multi-perspective research platform for AI policy and safety literature. It models four points-of-view camps as a Belief–Desire–Intention (BDI) taxonomy, runs a three-agent debate engine (Accelerationist, Safetyist, Skeptic), and surfaces conflicts, argument edges, and source lineage across AI-policy positions.

The Taxonomy Editor is an Electron + React application with an HTTP API that mirrors its desktop IPC bridge. Node IDs follow \`{pov}-{category}-{NNN}\`, where \`pov\` is one of \`acc\` (Accelerationist), \`saf\` (Safetyist), \`skp\` (Skeptic), or \`cc\` (Cross-cutting), and \`category\` is one of Beliefs, Desires, or Intentions.

## API

- [Health](/health): \`GET /health\` — liveness and data-root status (always public).
- [Taxonomy by POV](/api/taxonomy/{{FIRST_PREFIX}}): \`GET /api/taxonomy/{pov}\` — taxonomy nodes for a camp (\`pov\` = {{POV_LIST}}).
- [Edges](/api/edges): \`GET /api/edges\` — AIF-aligned argument edges between nodes.
- [Debates](/api/debates): \`GET /api/debates\` — saved three-agent debate runs; \`GET /api/debates/{id}\` for a single run.
- AI proxy: \`POST /api/ai/generate\` — multi-backend AI generation (Gemini / Claude / Groq), tier-gated.

Most \`/api/*\` endpoints require authentication in multi-user deployments; \`/health\` and \`/llms.txt\` are always public.

## Documentation

- [Source repository](https://github.com/AI-Rosetta-Stone/ai-triad-research)
- [llms.txt convention](https://llmstxt.org)
`;

/** The camps a topic has, in order: what the route list names. */
export type LlmsTxtCamps = readonly { readonly prefix: string }[];

/**
 * t/2748: the /llms.txt body for a topic. The route list names the topic's OWN camp prefixes (the first in the example link, all of them in the pov list, then the platform's cross-cutting cc);
 * no prefix of the AI topic is in this file's code. For the AI topic (acc, saf, skp) the body is byte-equal to the former static text. A topic with no camps gets cc alone.
 */
export function buildLlmsTxt(camps: LlmsTxtCamps): string {
  const prefixes = [...camps.map((c) => c.prefix), 'cc'];
  return LLMS_TXT_TEMPLATE
    .replace('{{FIRST_PREFIX}}', prefixes[0])
    .replace('{{POV_LIST}}', prefixes.map((x) => `\`${x}\``).join(' | '));
}
