// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The inquiry schemas of one topic (t/3109, ruling t/3109#2). An answer keys camps by NODE-ID PREFIX, from the topic's manifest; `cc` is accepted for the built-in
 * AI topic only; an undeclared camp is refused on read and on write. `request.tagSelection.pov` and the applied tag's `pov` stay camp KEYS.
 *
 * The topic comes from the store or request the answer is read through, never from the answer or the client.
 *
 * Each schema here is the AI one with its camp-bearing members replaced (`extend`), so strictness, passthrough and every other field stay as declared once. A camp
 * member added to an AI schema and not replaced here would keep the AI codes, which refuses another topic's camp rather than admitting it.
 */

import { z } from 'zod';
import { createAppliedTagSchema, createPovNameSchema, createTagSelectionSchema, type PovTopic } from '../schema/povTags.js';
import { BUILTIN_AI_MANIFEST } from '../topic/builtinAi.js';
import { CommunityInquiryResultSchema, stripGatedUploadKeys } from './inquiryPayloadSchema.js';
import { parseInquiryResult } from './parse.js';
import { PublicInquiryShareReadSchema, PublicInquiryShareSchema, toPublicInquiryShare } from './publicShare.js';
import {
  CampVerdictSchema, ConvergenceSchema, GroundingEnvelopeSchema, InquiryRequestSchema, InquiryResultSchema, NodeRefSchema, ResolvedDerivationSchema,
  StoredInquiryRequestSchema, checkTagSelection, type InquiryRequest, type InquiryResult,
} from './schema.js';

/** What these schemas need of a topic: its id and camps. A TopicContext satisfies it. */
export interface InquiryTopic extends PovTopic {
  readonly id: string;
}

/** The AI topic's cross-cutting code. Its stored answers carry it (grounding writes its coverage); no other topic has such a camp. */
export const AI_SHARED_CAMP = 'cc';

/** The camp codes an answer of `topic` may carry. The server's inquiry projection uses this set too (not the engagement set, which adds `cc` for every topic). */
export function inquiryCampSet(topic: InquiryTopic): ReadonlySet<string> {
  const prefixes = topic.camps.map((c) => c.prefix);
  return new Set(topic.id === BUILTIN_AI_MANIFEST.topic.id ? [...prefixes, AI_SHARED_CAMP] : prefixes);
}

export function createInquirySchemas(topic: InquiryTopic) {
  const Camp = z.enum([...inquiryCampSet(topic)] as [string, ...string[]]);
  const povName = createPovNameSchema(topic);
  const TagSelection = createTagSelectionSchema(povName);
  const AppliedTag = createAppliedTagSchema(povName);

  const Request = z.object({ ...InquiryRequestSchema.shape, tagSelection: TagSelection.optional() }).strict().superRefine((req, ctx) => checkTagSelection(req as InquiryRequest, ctx));
  const NodeRef = NodeRefSchema.extend({ camp: Camp });
  const Convergence = ConvergenceSchema.extend({ nodes: z.array(NodeRef) });
  const coverage = GroundingEnvelopeSchema.shape.campCoverage.unwrap().valueType;
  const Grounding = GroundingEnvelopeSchema.extend({
    nodesByCamp: z.partialRecord(Camp, z.array(NodeRef)),
    campCoverage: z.partialRecord(Camp, coverage).optional(),
  });
  const campVerdictMembers = { camp: Camp, nodes: z.array(NodeRef) };
  const Result = InquiryResultSchema.extend({
    request: StoredInquiryRequestSchema.extend({ tagSelection: TagSelection.passthrough().optional() }),
    campVerdicts: z.array(CampVerdictSchema.extend(campVerdictMembers)),
    convergences: z.array(Convergence),
    derivation: ResolvedDerivationSchema.extend({ tag: AppliedTag.optional() }),
    grounding: Grounding,
  });

  // The public share, write side (strict) and read side (tolerant): the same camp members replaced in each.
  const share = <S extends typeof PublicInquiryShareSchema | typeof PublicInquiryShareReadSchema>(base: S) => {
    const s = base.shape as typeof PublicInquiryShareSchema.shape;
    const node = s.grounding.shape.nodesByCamp.valueType.element.extend({ camp: Camp });
    const strictness = base === PublicInquiryShareSchema;
    const publicNode = strictness ? node : node.passthrough();
    return (base as typeof PublicInquiryShareSchema).extend({
      request: (s.request as z.ZodObject).extend({ tagSelection: (strictness ? TagSelection : TagSelection.passthrough()).optional() }),
      campVerdicts: z.array(base.shape.campVerdicts.element.extend({ camp: Camp, nodes: z.array(publicNode) })),
      convergences: z.array(base.shape.convergences.element.extend({ nodes: z.array(publicNode) })),
      derivation: (base.shape.derivation as z.ZodObject).extend({ tag: (strictness ? AppliedTag.strict() : AppliedTag.passthrough()).optional() }),
      grounding: (base.shape.grounding as z.ZodObject).extend({ nodesByCamp: z.partialRecord(Camp, z.array(publicNode)) }),
    });
  };
  const PublicShare = share(PublicInquiryShareSchema);
  const PublicShareRead = share(PublicInquiryShareReadSchema);

  const CommunityVerdict = CommunityInquiryResultSchema.shape.campVerdicts.element.extend(campVerdictMembers);
  const CommunityResult = CommunityInquiryResultSchema.extend({
    request: Result.shape.request,
    campVerdicts: z.array(CommunityVerdict),
    convergences: z.array(Convergence),
    derivation: Result.shape.derivation,
    grounding: Grounding,
  });
  const Payload = z.preprocess(stripGatedUploadKeys, z.object({ result: CommunityResult, note: z.string().max(5000).default('') }).strict());

  return {
    Camp,
    Request,
    Result,
    PublicShare,
    PublicShareRead,
    CommunityResult,
    Payload,
    /** parseInquiryResult against this topic's camps. */
    parseResult: (raw: unknown): InquiryResult => parseInquiryResult(raw, Result),
    /** toPublicInquiryShare, checked against this topic's share schema. */
    toPublicShare: (result: InquiryResult) => toPublicInquiryShare(result, PublicShare),
  };
}
