// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2749: consolidated route registration — extracted from server.ts to reclaim
// headroom at the 1500-line ESLint gate. Registration ORDER IS LOAD-BEARING (the
// router matches the first route whose path template fits a request). Every
// register* call is placed here at the position it held in server.ts, preserving
// the routeTable snapshot order documented in each module's extraction comment.

import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { registerMetaRoutes } from './meta.js';
import { registerTaxonomyRoutes } from './taxonomy.js';
import { registerRelevantNodesRoutes } from './relevantNodes.js';
import { registerAttributionRoutes } from './attribution.js';
import { registerConflictsRoutes } from './conflicts.js';
import { registerOrganizationsRoutes } from './organizations.js';
import { registerEntityRoutes } from './entity.js';
import { registerMentionsRoutes } from './mentions.js';
import { registerPublicShareRoutes } from './publicShare.js';
import { registerOpedShareRoutes } from './opedShare.js';
import { registerInquiryShareRoutes } from './inquiryShare.js';
import { registerEdgesRoutes } from './edges.js';
import { registerCorpusCountRoutes } from './corpusCount.js';
import { registerDocumentEvidenceRoutes } from './documentEvidence.js';
import { registerAdminRoutes } from './admin.js';
import { registerDataRoutes } from './data.js';
import { registerKeysRoutes } from './keys.js';
import { registerAiRoutes } from './ai.js';
import { registerChatRoutes } from './chat.js';
import { registerChatShareRoutes } from './chatShare.js';
import { registerDebatesRoutes } from './debates.js';
import { registerRoundTitlesRoutes } from './roundTitles.js';
import { registerGlossaryRoutes } from './glossary.js';
import { registerLinkTargetsRoutes } from './linkTargets.js';
import { registerDebateShareRoutes } from './debateShare.js';
import { registerDiagnosticsRoutes } from './diagnostics.js';
import { registerCommunityRoutes } from './community.js';
import { registerCommunityDraftRoutes } from './communityDraft.js';
import { registerCommunityGlossaryRoutes } from './communityGlossary.js';
import { registerLeadImageRoutes } from './leadImage.js';
import { registerAlignedRoutes } from './aligned.js';
import { registerOpedRoutes } from './oped.js';
import { registerDocumentsRoutes } from './documents.js';
import { registerBriefExportsRoutes } from './briefExports.js';
import { registerInquiryRoutes } from './inquiry.js';
import { registerTemplatesRoutes } from './templates.js';
import { registerSupportRoutes } from './support.js';
import { registerTopicRoutes } from './topic.js';
import { registerHarvestRoutes } from './harvest.js';
import { registerSourcesRoutes } from './sources.js';
import { registerSyncRoutes } from './sync.js';
import { registerOverlayConflictsRoutes } from './overlayConflicts.js';
import { registerSessionRoutes } from './session.js';
import { registerPreferencesRoutes } from './preferences.js';
import { registerCanaryRoutes } from './canary.js';
import { registerNodeDeleteLogRoutes } from './nodeDeleteLog.js';
import { registerPovTagProposalsRoutes } from './povTagProposals.js';
import { registerPolicyRegistryRoutes } from './policyRegistry.js';
import { registerDiagForwardedRoutes } from './diagForwarded.js';

export function registerAllRoutes(router: Router, ctx: ServerCtx): void {
  registerMetaRoutes(router, ctx);
  registerTaxonomyRoutes(router, ctx);
  registerRelevantNodesRoutes(router, ctx); // t/3257 T2 — POST /api/taxonomy/relevant-nodes (server-side relevance)
  registerAttributionRoutes(router, ctx); // t/3297 — POST /api/argument-network/attribution (server-side claim attribution)
  registerConflictsRoutes(router, ctx);
  registerOrganizationsRoutes(router, ctx);
  registerEntityRoutes(router, ctx);
  registerMentionsRoutes(router, ctx);
  registerPublicShareRoutes(router, ctx);
  registerOpedShareRoutes(router, ctx);
  registerInquiryShareRoutes(router, ctx); // t/3653 — GET /api/public/inquiry/:shareId (anon public read)
  registerEdgesRoutes(router, ctx);
  registerCorpusCountRoutes(router, ctx); // t/1217 — GET /api/corpus/source-count (Home "N source documents")
  registerAdminRoutes(router, ctx);
  registerTopicRoutes(router, ctx); // t/2603 — GET /api/topic (the request topic's manifest)
  registerDataRoutes(router, ctx);
  registerKeysRoutes(router, ctx);
  registerAiRoutes(router, ctx);
  registerChatRoutes(router, ctx);
  registerChatShareRoutes(router, ctx); // t/4925 — POST/DELETE /api/chat/:id/share + GET /api/public/chat/:shareId (t/4787/#4545 merged but never wired in)
  registerDebatesRoutes(router, ctx);
  registerRoundTitlesRoutes(router, ctx); // t/2293 — POST /api/debates/:id/round-titles (hosted round titles pass)
  registerGlossaryRoutes(router, ctx); // t/1529 (t/1524 C) — GET/PUT /api/debates/:id/glossary, POST .../glossary/draft, GET /api/entities/similar
  registerLinkTargetsRoutes(router, ctx); // t/1621 (t/1616 C) — GET /api/link-targets/search
  registerDebateShareRoutes(router, ctx); // t/4788 — POST/DELETE /api/debate/:id/share + GET /api/public/debate/:shareId
  registerDiagnosticsRoutes(router, ctx);
  registerCommunityRoutes(router, ctx);
  registerCommunityDraftRoutes(router, ctx); // t/184: the DraftStore's HTTP layer; its own file
  registerCommunityGlossaryRoutes(router, ctx); // t/1563: PUT /api/community/debates/:id/glossary (admin write of a community debate's glossary layer)
  registerAlignedRoutes(router, ctx); // t/2511 — GET /api/nodes/:id/aligned (the Aligned tab, t/2509)
  registerLeadImageRoutes(router, ctx); // t/2247 — GET /api/debates/:id/lead-image, /api/public/debate/:shareId/lead-image, /api/community/debates/:id/lead-image
  registerOpedRoutes(router, ctx);
  registerDocumentsRoutes(router, ctx); // t/274 — POST /api/documents/extract (streams its own capped body)
  registerDocumentEvidenceRoutes(router, ctx); // t/1427 — GET /api/documents/:docId/evidence (dual-format evidence read layer, t/1423)
  registerBriefExportsRoutes(router, ctx);
  registerInquiryRoutes(router, ctx); // t/3581 — POST /api/inquiry (202) + GET /api/inquiry/:jobId. Unique prefix; order-independent.
  registerTemplatesRoutes(router, ctx);
  registerSupportRoutes(router, ctx);
  registerHarvestRoutes(router, ctx);
  registerSourcesRoutes(router, ctx);
  registerSyncRoutes(router, ctx);
  registerOverlayConflictsRoutes(router, ctx); // t/4312/t/4315 — /api/sync/overlay-conflicts/{use-theirs,keep-mine}; unique prefix, order-independent
  registerSessionRoutes(router, ctx);
  registerPreferencesRoutes(router, ctx);
  registerNodeDeleteLogRoutes(router, ctx); // t/3860 — POST /api/node-delete-log (node-deletion audit log)
  registerPovTagProposalsRoutes(router, ctx); // t/4055 — GET /api/pov-tag-proposals + POST /api/pov-tag-proposals/review
  registerPolicyRegistryRoutes(router, ctx); // t/4039 — POST /api/policy-registry/recount
  // t/3206: canary storm-window loop-sampler control routes (/internal/canary/*). Unique prefix →
  // no collision with any group above, so appended last (order-independent). Flag-gated (404 off).
  registerCanaryRoutes(router, ctx);
  // t/4410 TEMPORARY — GET /api/diag/forwarded-headers, staging-only (404 elsewhere). Unique prefix,
  // order-independent. Remove after the getClientIp() X-Forwarded-For fix lands.
  registerDiagForwardedRoutes(router, ctx);
}
