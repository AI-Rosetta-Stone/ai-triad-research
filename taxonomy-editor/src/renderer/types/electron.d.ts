// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { Organization, OrganizationEdge } from '@lib/organizations/types';
import type { EntityDetail, EntitySummary, EntityListQuery } from '@lib/entities/types';
import type { ContainerMentions } from '@lib/entities/mentionTypes';
import type { DebateGlossary, GlossaryDraftRequest, GlossaryDraftResult, RegistryAddRequest, SavedDebateGlossary, SimilarEntitiesResult } from '../bridge/debateGlossaryTypes';
import type { EdgesFile } from '@lib/debate/taxonomyTypes';
import type { OpenTopicAnswer } from '../bridge/openTopicTypes';
import type { TopicPersonasAnswer } from '../bridge/topicPersonasTypes';
import type { AcceptRequest, ReviewRead, ReviewRunSummary, ReviewWriteResult } from '../bridge/reflectionReviewTypes';
import type { SourceMarksAnswer } from '../bridge/sourceMarksTypes';
import type { DynamicModelEntry } from '@lib/ai-client/registry';
import type { UserPreferences, BriefExportRequest, BriefExportJobView, BriefExportRecord, FetchRelevantNodesPayload, RelevantTaxonomyResult, FetchClaimAttributionPayload, ClaimAttributionResponse, GenerateTextIpcPayload, StartInquiryRequest, InquiryStatusResponse, InquiryResult, InquiryResultSummary, NodeDeleteLogEntry, RefreshModelsRequest, RefreshModelsResponse } from '../bridge/types';
import type { BriefArtifactName } from '../../../../lib/brief/types';
import type { StopReason } from '@lib/ai-client/types';
import type { OpEdSet, OpEdSetSummary } from '@lib/oped/types';
import type { SourceReference, SourceCardMeta } from '@lib/sourceIndex/types';
import type { DocumentEvidence, EvidenceOptions } from '@lib/claims/documentEvidenceTypes';
import type { AlignedRow } from '../../../../lib/taxonomy/aligned'; // relative: '@lib/taxonomy/aligned' is not a declared tsconfig path, so depcruise could not resolve it (t/3982 ceiling 0);

export interface ElectronAPI {
  // Inquiry — desktop parity (t/3579). idempotencyKey accepted for signature parity with the
  // web bridge; unused on desktop (single-process, no idempotency window to dedupe against).
  // `getInquiry` resolves null when the job is unknown (electron-bridge.ts maps this to a thrown
  // error for AppAPI parity with the web bridge's 404). Types imported from bridge/types.ts
  // (t/3582) — StartInquiryRequest/InquiryRequest and InquiryStatusResponse are structurally
  // identical to the REST contract either way; consolidated here per t/3579#1 (ElectronMain) to
  // drop the transient local duplicates from t/3579's initial landing.
  startInquiry: (request: StartInquiryRequest, idempotencyKey?: string) => Promise<{ jobId: string }>;
  getInquiry: (jobId: string) => Promise<InquiryStatusResponse | null>;
  /** "My Questions" history (t/3683) — reads the desktop-local persisted index. */
  listInquiries: () => Promise<InquiryResultSummary[]>;
  /** Export an inquiry answer via a native save dialog (t/3683). */
  exportInquiryToFile: (
    result: InquiryResult,
    title: string,
    format: 'json' | 'markdown' | 'pdf',
  ) => Promise<{ cancelled: boolean; filePath?: string }>;
  /** t/4895/t/4892: desktop parity for rename/delete. */
  renameInquiry: (jobId: string, title: string) => Promise<void>;
  deleteInquiry: (jobId: string) => Promise<void>;

  // Brief Export — desktop parity (t/2840). download returns raw bytes (the bridge wraps a Blob).
  createBriefExport: (debateId: string, body: BriefExportRequest) => Promise<{ jobId: string }>;
  getBriefExportJob: (jobId: string) => Promise<BriefExportJobView>;
  listBriefExports: (debateId: string) => Promise<BriefExportRecord[]>;
  downloadBriefArtifact: (exportId: string, name: BriefArtifactName) => Promise<Uint8Array | null>;
  deleteBriefExport: (exportId: string) => Promise<void>;
  /** t/3532: typed to match preload.cts's actual `{ ...process.versions }` spread exactly
   *  (NodeJS.ProcessVersions, augmented with `electron`/`chrome` by Electron's own ambient
   *  types) — a generic `Record<string, string | undefined>` satisfied the old one-directional
   *  check but failed the reverse: an index signature isn't assignable to a type with specific
   *  required named properties (electron, chrome, node, v8, ...). */
  processVersions: NodeJS.ProcessVersions;
  osRelease: string;
  /** t/3532: process.platform/process.arch, exposed synchronously alongside osRelease. Typed
   *  to match preload.cts's actual `process.platform`/`process.arch` values exactly — a plain
   *  `string` would satisfy preload→declared assignability but fail the reverse (mutual)
   *  direction, since not every string is a valid NodeJS.Platform/Architecture literal. */
  osPlatform: NodeJS.Platform;
  /** t/418: app.getAppPath() of the running main process (the code actually executing), or null. */
  appPath: string | null;
  /** t/418: USERPROFILE of the running main process, for redacting redirected profiles from dumps; null when unset. */
  userProfile: string | null;
  osArch: NodeJS.Architecture;
  /** t/2766: performance.now() stamp from when contextBridge.exposeInMainWorld ran. */
  preloadTimestamp: number;
  getEmbeddingInfo: () => Promise<{ backend: string; execution_provider?: string; calibration_version?: number }>;

  // User preferences (t/2118) — optional until handler confirmed present
  getPreferences?: () => Promise<UserPreferences | null>;
  setPreferences?: (prefs: UserPreferences) => Promise<void>;

  // Taxonomy directories
  getTaxonomyDirs: () => Promise<string[]>;
  getActiveTaxonomyDir: () => Promise<string>;
  setTaxonomyDir: (dirName: string) => Promise<void>;

  // Taxonomy CRUD
  loadTaxonomyFile: (pov: string, opts?: { forEdit?: boolean }) => Promise<unknown>;
  loadTaxonomyFilesForEdit: (povs: string[]) => Promise<unknown[]>;
  taxonomyFilesInUse: (povs: string[]) => Promise<void>;
  /** t/3564: the past-edit review runs, newest first. Desktop only. */
  listReflectionReviews: () => Promise<ReviewRunSummary[]>;
  /** t/3564: one run with its decisions; settles an Accept or Undo that had stopped partway. Desktop only. */
  readReflectionReview: (runId: string) => Promise<ReviewRead>;
  /** t/3564: Keep current or Skip; changes nothing on the idea. Desktop only. */
  decideReflectionReview: (runId: string, nodeId: string, state: 'kept' | 'skipped') => Promise<ReviewWriteResult>;
  /** t/3564: save the accepted text and ticked new ideas. The page reloads with reloadKeepingEdits afterwards. Desktop only. */
  acceptReflectionReview: (runId: string, nodeId: string, request: AcceptRequest) => Promise<ReviewWriteResult>;
  /** t/3564: put back the text from before the Accept. Desktop only. */
  undoReflectionReview: (runId: string, nodeId: string) => Promise<ReviewWriteResult>;
  saveTaxonomyFile: (pov: string, data: unknown) => Promise<{ staleFiles: string[] } | undefined>;
  // New-edge persistence (t/1816) — unconditionally implemented since; required-ness
  // verified t/3532.
  saveEdges: (data: EdgesFile) => Promise<{ staleFiles: string[] } | undefined>;
  loadPolicyRegistry: () => Promise<unknown>;
  // t/4034/t/4038: typed from the shared contract (lib/policy/registryRecount.ts).
  recountPolicyMembers: (ids: string[]) => Promise<import('@lib/policy/registryRecount').RecountPolicyMembersResult>;
  // t/4052/t/4054: typed from the shared contract (lib/schema/povTagProposals.ts).
  loadPovTagProposals: () => Promise<import('@lib/schema/povTagProposals').PovTagProposalsFile | null>;
  reviewPovTagProposal: (nodeId: string, decision: import('@lib/schema/povTagProposals').ProposalDecision, expectedStatus: import('@lib/schema/povTagProposals').ProposalStatus) => Promise<import('@lib/schema/povTagProposals').ApplyProposalDecisionResult>;
  loadLineageCategories: () => Promise<unknown>;
  // t/3852/t/3859: durable delete-audit log. Optional until the IPC handler lands
  // (ElectronMain) — the bridge graceful-degrades (WARN + resolve) while absent.
  logNodeDeletion?: (entry: NodeDeleteLogEntry) => Promise<void>;
  loadLineageInfo: () => Promise<Record<string, unknown>>;
  loadEdges: (opts?: { forEdit?: boolean }) => Promise<unknown>;
  getEdgeDetail: (index: number) => Promise<unknown>;
  updateEdgeStatus: (index: number, status: string) => Promise<unknown>;
  swapEdgeDirection: (index: number) => Promise<unknown>;
  bulkUpdateEdges: (indices: number[], status: string) => Promise<unknown>;
  buildNodeSourceIndex: () => Promise<unknown>;
  buildPolicySourceIndex: () => Promise<unknown>;
  // t/4335: optional — ElectronMain's IPC handler (main/ipc/taxonomyHandlers.ts + preload.cts)
  // hasn't landed yet (child ticket filed); electron-bridge.ts falls back when absent.
  getSourceCard: (docId: string) => Promise<import('../bridge/types').SourceCardAnswer>;
  getNodeSources?: (nodeId: string) => Promise<{ sources: SourceReference[]; cards: Record<string, SourceCardMeta>; indexVersion: number }>;
  /** t/2512 (t/2509): rows for the 'Aligned' tab; unknown id -> []. Exactly AlignedRow[] from lib/taxonomy/aligned.ts. */
  getAlignedItems?: (nodeId: string) => Promise<AlignedRow[]>;
  getDocumentEvidence?: (docId: string, opts?: Pick<EvidenceOptions, 'includeRejected'>) => Promise<DocumentEvidence>; // t/1423, preload t/1426

  // Conflict CRUD
  loadConflictFiles: (opts?: { forEdit?: boolean }) => Promise<unknown[]>;
  // Unconditionally implemented in preload.cts; required-ness verified t/3532.
  loadConflictClusters: () => Promise<unknown | null>;
  loadAggregatedCruxes: () => Promise<unknown | null>;
  saveConflictFile: (claimId: string, data: unknown) => Promise<{ staleFiles: string[] } | undefined>;
  createConflictFile: (claimId: string, data: unknown) => Promise<void>;
  deleteConflictFile: (claimId: string) => Promise<void>;

  // Summaries & Sources
  discoverSources: () => Promise<unknown[]>;
  loadSummary: (docId: string) => Promise<unknown | null>;
  loadSnapshot: (sourceId: string) => Promise<{ content: string } | null>;
  /** t/1513: live-list the models on an Ollama server (omitted: the saved ollamaBaseUrl). An unreachable host is `error`, not a rejection. */
  listOllamaModels: (baseUrl?: string) => Promise<{ models: DynamicModelEntry[]; error?: string }>;
  getOllamaLoadedModels: (modelId: string) => Promise<{ target: string; loaded: string[] } | null>;
  resolveSourceDocument: (docId: string) => Promise<{ available: boolean; type: 'pdf' | 'markdown' | null; content?: string; path?: string }>;
  loadSourceEvidenceIndex: () => Promise<Record<string, unknown> | null>;
  loadDocTitles: () => Promise<Record<string, string> | null>;
  // IPC handler (`load-greatest-hits`, ElectronMain, t/1998) — unconditionally implemented
  // since; required-ness verified t/3532. electron-bridge.ts's `?.() ?? null` fallback is
  // harmless on a required function and left as-is.
  loadGreatestHits: () => Promise<{ node_ids: string[] } | null>;
  getSourceEvidence: (nodeIds: string[], pov: string) => Promise<{
    facts: unknown[]; keyPoints: unknown[]; formattedBlock: string;
    nodesCovered: string[]; totalCandidates: number;
  }>;
  runEvidenceQbaf: (claimText: string, claimId: string, model?: string) => Promise<{
    computed_strength: number;
    qbaf_iterations: number;
    evidence_items: Array<{ id: string; source_doc_id: string; text: string; relation: 'support' | 'contradict'; similarity: number }>;
    claim_id: string;
  } | null>;

  // Data management
  isDataAvailable: () => Promise<boolean>;
  getDataRoot: () => Promise<string>;
  cloneDataRepo: (targetPath: string) => Promise<{ success: boolean; message: string }>;
  setDataRoot: (newRoot: string) => Promise<void>;
  topicList: () => Promise<unknown>;
  topicPickFolder: () => Promise<unknown>;
  topicSwitch: (folder: string) => Promise<unknown>;
  topicForget: (folder: string) => Promise<void>;
  topicShowFolder: (folder: string) => Promise<void>;
  topicNewPlace: (name: string) => Promise<import('../bridge/topicSwitchTypes').NewTopicPlace>;
  topicNewChangePlace: () => Promise<{ cancelled: boolean }>;
  topicNewCreate: (name: string) => Promise<import('../bridge/topicSwitchTypes').TopicSwitch>;
  pickDirectory: (defaultPath?: string) => Promise<{ cancelled: boolean; path?: string }>;
  checkDataUpdates: () => Promise<unknown>;
  pullDataUpdates: () => Promise<unknown>;
  getChangedFiles: () => Promise<{ path: string; status: string }[]>;
  getFileDiff: (filePath: string) => Promise<string>;

  // AI models & keys
  /** t/3047: the open pack's public manifest and page-copy slots; errors come back as a value. Desktop only. */
  getOpenTopic: () => Promise<OpenTopicAnswer>;
  /** t/2751: the open topic's personas and wording; a resolver error comes back as a value. Desktop only. */
  getTopicPersonas: () => Promise<TopicPersonasAnswer>;
  /** t/3303: which of the served topic's points have no source. Desktop only. */
  getSourceMarks: () => Promise<SourceMarksAnswer>;
  loadAIModels: () => Promise<unknown>;
  refreshAIModels: (opts?: RefreshModelsRequest) => Promise<RefreshModelsResponse>;
  // Unconditionally implemented in preload.cts; required-ness verified t/3532.
  validateApiKey: (key: string, backend: string) => Promise<{ valid: boolean; error?: string }>;
  verifyStoredKeys: (backend: string) => Promise<{ results: { index: number; masked: string; valid: boolean; error?: string }[] }>;
  setApiKey: (key: string, backend?: string) => Promise<void>;
  hasApiKey: (backend?: string) => Promise<boolean>;
  addApiKey: (key: string, backend?: string) => Promise<number>;
  removeApiKey: (index: number, backend?: string) => Promise<void>;
  getApiKeys: (backend?: string) => Promise<string[]>;
  deleteApiKey: (backend?: string) => Promise<void>;
  deleteAllApiKeys: () => Promise<void>;
  // t/3532: preload.cts's actual return also carries keyCount/maskedKeys (multi-key
  // backends) — this declaration was under-specified, not preload over-claiming.
  getApiKeySummary: () => Promise<{ backend: string; hasKey: boolean; maskedKey: string | null; keyCount: number; maskedKeys: string[] }[]>;
  exportKeysForSharing: (passphrase: string) => Promise<{ dataUrl: string; payloadText: string }>;
  importKeysFromSharing: (payload: { v: number; salt: string; iv: string; data: string; tag: string }, passphrase: string) => Promise<string[]>;

  // AI generation
  // Single-payload signature (t/3528) — see GenerateTextIpcPayload. `requestId` (t/2508)
  // correlates the request so `cancelGenerate` can abort the exact in-flight provider call.
  // t/4048: servedModel is the registry id the call actually resolved to (after defaulting) —
  // present so the debate store can mark a renderer run 'tracked' (e/268#6 condition 3).
  // 'tracked' = failover-tracked, NOT provider-identity-verified; provider-side substitution
  // is the ai.model_identity FR event's job (t/3731). See bridge/types.ts generateText doc.
  generateText: (payload: GenerateTextIpcPayload) => Promise<{ text: string; stopReason?: StopReason; servedModel?: string }>;
  // Fire-and-forget cancel for an in-flight generateText (t/2508, wired t/2509) —
  // unconditionally implemented since; required-ness verified t/3532. electron-bridge.ts's
  // `?.()` call site is harmless on a required function and left as-is.
  cancelGenerate: (requestId: string) => void;
  /** `searchQuery` is what a separate search engine is asked, when the prompt is longer than what it should search for (t/3523). */
  generateTextWithSearch: (prompt: string, model?: string, searchQuery?: string) => Promise<{
    text: string;
    searchQueries?: string[];
    citations?: { uri: string; title: string; segments: { startIndex: number; endIndex: number; text?: string; confidence?: number }[] }[];
  }>;
  startChatStream: (systemInstruction: string, messages: { role: 'user' | 'model'; content: string }[], model?: string, temperature?: number, urlContext?: boolean) => Promise<string>;
  onChatStreamChunk: (callback: (chunk: string) => void) => () => void;
  onChatStreamDone: (callback: (fullText: string) => void) => () => void;
  onChatStreamError: (callback: (error: string) => void) => () => void;
  onChatStreamUrlMetadata: (callback: (metadata: unknown) => void) => () => void;
  onChatStreamGenerationContext: (callback: (context: { raw_prompt?: string; raw_response?: string }) => void) => () => void;
  setDebateTemperature: (temp: number | null) => Promise<void>;
  onGenerateTextProgress: (callback: (progress: { attempt: number; maxRetries: number; backoffSeconds: number; limitType: string; limitMessage: string }) => void) => () => void;
  // onBriefTimeout / onBriefRetriesExhausted removed (t/2307) — brief-timeout now
  // uses a renderer-local bus in electron-bridge, not an IPC channel on electronAPI.

  // Embeddings & NLI
  computeEmbeddings: (texts: string[], ids?: string[], options?: { localOnly?: boolean }) => Promise<{ vectors: number[][] }>;
  updateNodeEmbeddings: (nodes: { id: string; text: string; pov: string; exclusionText?: string }[]) => Promise<{ staleNodeIds: string[] }>;
  computeQueryEmbedding: (text: string, options?: { localOnly?: boolean }) => Promise<{ vector: number[] }>;
  // t/3258 (T3): the renderer's view of the main-process handler ElectronMain implements in preload —
  // mirrors routes/relevantNodes.ts via the shared lib (parity by construction). Contract shared with
  // the web transport through bridge/types.ts.
  fetchRelevantNodes: (payload: FetchRelevantNodesPayload) => Promise<RelevantTaxonomyResult>;
  // t/3316: the renderer's view of the main-process attribution handler ElectronMain implements (t/3322)
  // — computes from the LOCAL corpus via the same pure fn. Contract shared with web via bridge/types.ts.
  computeAttribution: (payload: FetchClaimAttributionPayload) => Promise<ClaimAttributionResponse>;
  // t/348: read-only chat synthetic-statement lookup (ElectronMain handler, src/main/ipc/taxonomyHandlers.ts).
  chatSyntheticStatements: (payload: { pov: string; queryText: string; nodeIds: string[] }) => Promise<Record<string, { text: string; index: number } | null>>;
  nliClassify: (pairs: Array<{ text_a: string; text_b: string }>) => Promise<{ results: Array<{ nli_label: string; nli_entailment: number; nli_neutral: number; nli_contradiction: number; margin: number }> }>;

  // Debate sessions
  listDebateSessions: () => Promise<unknown[]>;
  loadDebateSession: (id: string) => Promise<unknown>;
  saveDebateSession: (session: unknown, caller: string) => Promise<void>;
  deleteDebateSession: (id: string) => Promise<void>;
  exportDebateToFile: (session: unknown, format?: string, exportOptions?: { includeTaxonomyRefs?: boolean; includeReasoning?: boolean }) => Promise<{ cancelled: boolean; filePath?: string }>;
  printBriefToPdf: (html: string) => Promise<{ cancelled: boolean; filePath?: string }>;
  getDebateLeadImage: (debateId: string) => Promise<{ image: string } | null>;
  pickDebateLeadImage: (debateId: string) => Promise<{ lead_image?: unknown; lead_image_attempt: unknown } | null>;
  runDebateRoundTitles: (debateId: string) => Promise<{ round_titles?: unknown; round_titles_attempt: unknown } | null>;
  loadDebateComments: (debateId: string) => Promise<unknown>;
  saveDebateComments: (debateId: string, data: unknown) => Promise<void>;
  // Debate glossary, admin layer (t/1530); sharpened to the bridge types by t/1531.
  loadDebateGlossary: (debateId: string) => Promise<{ glossary: unknown; version: string }>; // preload.cts types `glossary` unknown; bridge/electron-bridge.ts narrows it until ElectronMain sharpens preload (t/1531)
  saveDebateGlossary: (debateId: string, glossary: DebateGlossary, baseVersion: string, opts?: { registryAdd?: RegistryAddRequest[] }) => Promise<unknown>; // preload types created/refused with string kinds; electron-bridge.ts narrows to SavedDebateGlossary (t/1623)
  draftGlossaryTerm: (req: GlossaryDraftRequest) => Promise<GlossaryDraftResult>;
  findSimilarEntities: (term: string) => Promise<SimilarEntitiesResult>;
  // t/1622 / t/1623: preload.cts types these two as unknown; bridge/electron-bridge.ts narrows them to LinkTargetSearchResult and GlossaryLinkCapabilities until ElectronMain sharpens preload.
  searchLinkTargets: (req: unknown) => Promise<unknown>;
  getGlossaryLinkCapabilities: () => Promise<unknown>;
  generateNewsReport: (debateId: string) => Promise<{ article: string }>;

  // Chat sessions
  listChatSessions: () => Promise<unknown[]>;
  loadChatSession: (id: string) => Promise<unknown>;
  saveChatSession: (session: unknown) => Promise<void>;
  deleteChatSession: (id: string) => Promise<void>;
  exportChatToFile: (
    entries: { id: string; timestamp: string; speaker: string; content: string; taxonomy_refs: { node_id: string; label?: string; relevance: string }[] }[],
    format: 'markdown' | 'text' | 'pdf' | 'json',
    options: { title: string; mode: 'brainstorm' | 'inform' | 'decide'; pov: 'accelerationist' | 'safetyist' | 'skeptic'; baseUrl?: string /* t/2487: http(s) origin the PDF's taxonomy refs link to; absent = plain text */ },
  ) => Promise<{ cancelled: boolean; filePath?: string }>;

  // Op-Ed Studio (t/2575, t/2576, t/2591) — declared t/3532; preload.cts implemented these
  // unconditionally, but electron.d.ts never declared them, forcing 3 renderer call sites to
  // bypass this interface with local ad-hoc types / an `as unknown as` cast (t/3529 conformance
  // check finding). `params: unknown` on createOpEdSet matches preload.cts's actual (looser)
  // implementation — AppAPI's CreateOpEdPayload types it as CreateOpEdParams, an unverified
  // claim about IPC-handler-side validation; restating that here would just be conformance
  // theatre (t/3529#6 reasoning) without adding real safety, since preload also allows any value.
  // t/276: exactly one of topic, url or documentSource is sent (the renderer's CreateOpEdPayload union).
  createOpEdSet: (payload: {
    topic?: string;
    url?: string;
    documentSource?: { text: string; name: string };
    params: unknown;
    voices: string[];
  }) => Promise<{ set_id: string }>;
  // t/3191: the new-topic setup commands. Electron only; the web build rejects.
  planTopicCommand: (request: import('../../shared/topicSetupContract.js').TopicCommandRequest) => Promise<import('../../shared/topicSetupContract.js').TopicPlanOutcome>;
  runTopicCommand: (request: import('../../shared/topicSetupContract.js').TopicCommandRequest) => Promise<import('../../shared/topicSetupContract.js').TopicStepResult>;
  cancelTopicCommand: (runId: string) => void;
  readTopicSetupFlow: () => Promise<import('../../shared/topicSetupContract.js').TopicFlowRead>;
  readTopicSetupScope: () => Promise<import('../../shared/topicSetupContract.js').TopicScopeRead>;
  readTopicSetupSubtopics: () => Promise<import('../../shared/topicSetupContract.js').TopicSubtopicsRead>;
  readTopicSetupCamps: () => Promise<import('../../shared/topicSetupContract.js').TopicCampsRead>;
  isTopicSetupSourceOnly: () => Promise<boolean>; // t/3469
  readTopicSetupSeeds: () => Promise<import('../../shared/topicSetupContract.js').TopicSeedsRead>;
  readTopicSetupVoices: () => Promise<import('../../shared/topicSetupContract.js').TopicVoicesRead>;
  readTopicSetupTestDebate: () => Promise<import('../../shared/topicSetupContract.js').TopicTestDebateRead>;
  isPowerShellAvailable: () => Promise<boolean>;
  onTopicCommandProgress: (callback: (message: import('../../shared/topicSetupContract.js').TopicProgressMessage) => void) => () => void;
  /** t/3228: can this copy turn a web link into an op-ed source? An installed desktop copy may not; web always can. */
  canReadWebLinks: () => Promise<boolean>;
  cancelOpEdSet: (setId: string) => void;
  exportOpEdSet: (setId: string) => Promise<{ cancelled: boolean; filePath?: string }>;
  onOpEdProgress: (callback: (event: { set_id: string; voice: string; stage: string; error?: string }) => void) => () => void;
  listOpEdSets: () => Promise<OpEdSetSummary[]>;
  loadOpEdSet: (setId: string) => Promise<OpEdSet>;
  deleteOpEdSet: (setId: string) => Promise<void>;
  saveOpEdSet: (set: OpEdSet) => Promise<void>;

  // Harvest
  harvestCreateConflict: (conflict: Record<string, unknown>) => Promise<{ created: boolean }>;
  harvestAddDebateRef: (nodeId: string, debateId: string) => Promise<{ updated: boolean }>;
  harvestUpdateSteelman: (nodeId: string, attackerPov: string, newText: string) => Promise<{ updated: boolean }>;
  harvestAddVerdict: (conflictId: string, verdict: Record<string, unknown>) => Promise<{ updated: boolean }>;
  harvestQueueConcept: (concept: Record<string, unknown>) => Promise<{ queued: boolean }>;
  harvestSaveManifest: (manifest: Record<string, unknown>) => Promise<{ saved: boolean }>;

  // Dictionary
  loadDictionary: () => Promise<{ standardized: unknown[]; colloquial: unknown[]; lintViolations: unknown[] }>;

  // Proposals
  listProposals: () => Promise<unknown[]>;
  saveProposal: (filename: string, data: unknown) => Promise<{ saved?: boolean; error?: string }>;

  // PowerShell prompts
  readPsPrompt: (promptName: string, dir?: string) => Promise<{ text: string | null; error?: string }>;
  listPsPrompts: () => Promise<string[]>;

  // Research file access
  readResearchFile: (relativePath: string) => Promise<unknown>;
  writeResearchFile: (relativePath: string, data: unknown) => Promise<void>;

  // Synthetic corpus
  loadSyntheticCorpus: (pov: string) => Promise<unknown | null>;
  loadSyntheticEmbeddings: () => Promise<Record<string, { pov: string; vectors: number[][] }> | null>;
  updateSyntheticEmbeddings: (nodeId: string, pov: string, vectors: number[][]) => Promise<void>;

  // Feedback & error reporting
  submitFeedback: (rating: string, text?: string, category?: string, context?: Record<string, unknown>) => Promise<{ ok: boolean; id?: string }>;
  reportError: (error: { name: string; message: string; stack?: string; componentStack?: string }, context?: Record<string, unknown>) => Promise<{ ok: boolean }>;

  // Calibration
  getCalibrationHistory: () => Promise<{ current: unknown; history: unknown[] }>;
  getCalibrationLog: () => Promise<{ entries: unknown[]; validationReport: unknown }>;

  // Diagnostics
  openDiagnosticsWindow: () => Promise<void>;
  openPovProgressionWindow: () => Promise<void>;
  closeDiagnosticsWindow: () => Promise<void>;
  /** t/4642/t/4663: bring an already-open diagnostics popout to the front. */
  focusDiagnosticsWindow: () => Promise<'focused' | 'not-open'>;
  /** t/163: page zoom driven by the store's zoomLevel; the View menu sends commands back. */
  setZoomFactor: (factor: number) => void;
  onZoomCommand: (callback: (command: 'in' | 'out' | 'reset') => void) => () => void;
  sendDiagnosticsState: (state: unknown) => void;
  onDiagnosticsStateUpdate: (callback: (state: unknown) => void) => () => void;
  onDiagnosticsPopoutClosed: (callback: () => void) => () => void;

  // Debate popout
  openDebateWindow: (debateId: string, source?: string) => Promise<{ atCap: true } | void>;
  closeDebateWindow: (debateId: string) => Promise<void>;
  getCliFileArg: () => Promise<{ type: string; path: string; data?: unknown; error?: string } | null>;
  onDebateWindowLoad: (callback: (debateId: string) => void) => () => void;
  onDebatePopoutClosed: (callback: (debateId: string) => void) => () => void;
  requestReExtractClaims: (entryId: string) => void;
  onReExtractClaims: (callback: (entryId: string) => void) => () => void;

  // Data file diff popout
  openDiffWindow: (filePath: string) => Promise<void>;

  // Prompt Diff popout
  openPromptDiffWindow: (debateId: string, entryId: string) => Promise<void>;
  onPromptDiffContext: (callback: (ctx: { debateId: string; entryId: string }) => void) => void;

  // Chat popout
  openChatWindow: (chatId: string, source?: 'my' | 'community') => Promise<{ atCap: true } | void>;
  onChatPopoutClosed: (callback: (chatId: string) => void) => () => void;
  onChatWindowLoad: (callback: (chatId: string) => void) => () => void;

  // Flight recorder
  dumpFlightRecorder: (ndjson: string, dumpId?: string) => Promise<{ filePath: string; filename: string }>;
  openFile: (filePath: string) => Promise<void>;
  openFlightRecorderViewer: (dumpPath: string) => Promise<void>;
  // Unconditionally implemented in preload.cts; required-ness verified t/3532.
  forwardFlightEvent: (event: unknown) => void;
  triggerMainDump: () => Promise<{ filePath: string }>;
  onTriggerDump: (callback: () => void) => () => void;
  sendDumpResult: (result: { filePath: string }) => void;
  /** t/3532: raw `ipcRenderer.on` passthrough (event, payload) — the popout window's flight
   *  events forwarded to the main window, unwrapped like other on* handlers below. */
  onFlightEventFromPopup: (callback: (_e: unknown, payload: unknown) => void) => void;

  // Terminal
  terminalSpawn: () => Promise<void>;
  terminalWrite: (data: string) => Promise<void>;
  terminalResize: (cols: number, rows: number) => Promise<void>;
  terminalKill: () => Promise<void>;
  onTerminalData: (callback: (data: string) => void) => () => void;
  onTerminalExit: (callback: () => void) => () => void;

  // File operations
  fetchUrlContent: (url: string) => Promise<{ content: string; error?: string }>;
  pickDocumentFile: () => Promise<{ cancelled: boolean; filePath?: string; content?: string }>;
  /** t/966 (t/428): extract a dropped File on desktop; the path never reaches the renderer. */
  pickDocumentFromFile?: (file: File) => Promise<{ cancelled: boolean; reason?: 'no-path' | 'unsupported-type' | 'not-a-file' | 'too-large' | 'unreadable'; fileName?: string; content?: string; format?: string; wordCount?: number }>;
  /** t/634: main probes the real extractor once and caches the answer (ElectronMain). */
  documentExtractionAvailable?: () => Promise<boolean>;
  clipboardWriteText: (text: string) => Promise<void>;

  // Window control
  growWindow: (deltaWidth: number) => Promise<void>;
  shrinkWindow: (deltaWidth: number) => Promise<void>;
  isMaximized: () => Promise<boolean>;
  openExternal: (url: string) => Promise<void>;

  // Event listeners
  onReloadTaxonomy: (callback: () => void) => () => void;
  /** t/3581: File > Past reflection edits was picked. Desktop only. */
  onOpenPastEditReview: (callback: () => void) => () => void;
  onFocusNode: (callback: (nodeId: string) => void) => () => void;
  focusNodeInMainWindow: (nodeId: string) => void;
  /** t/4775/t/4761: pushed whenever the renderer's computed unload reason changes. */
  setUnloadReason: (reason: 'edits' | 'debate' | 'both' | null) => void;
  setTopicDraftWaiting: (waiting: boolean) => void;
  setSaveRunning: (running: boolean) => void;
  onClosingAfterSave: (callback: () => void) => () => void;
  captureScreenshot: (opts?: { width?: number; height?: number; defaultName?: string }) => Promise<{ cancelled: boolean; filePath?: string }>;

  // Community
  communitySubmit: (baseUrl: string, payload: { type: 'chat' | 'debate' | 'oped' | 'inquiry'; data: unknown; note?: string; publishDiagnosticsAck?: boolean }) => Promise<{ submissionId: string; diagnostics_status?: 'published' | 'not_published' | 'over_cap' }>;
  /** t/4746/t/4612: desktop Ask "Share to Community" — uploads the full InquiryResult to the unauthenticated draft endpoint. */
  submitAskToCommunity: (baseUrl: string, result: InquiryResult, note: string) => Promise<{ draftId: string; link: string }>;

  // Admin Review
  adminReviewConfigured: () => Promise<boolean>;
  adminReviewQueue: () => Promise<unknown>;
  adminReviewStats: () => Promise<unknown>;
  adminReviewDetail: (groupId: string) => Promise<unknown>;
  adminReviewAction: (action: unknown) => Promise<void>;
  adminRemoveCommunityItem: (type: 'chats' | 'debates' | 'opeds' | 'inquiries', id: string, reason?: string) => Promise<void>;
  /** t/4895/t/4894: admin rename with an audit record, all 4 community types. */
  renameCommunityItem: (type: 'chats' | 'debates' | 'opeds' | 'inquiries', id: string, title: string, reason?: string) => Promise<void>;

  // Organizations. Were marked optional pending ElectronMain wiring; all unconditionally
  // implemented in preload.cts now — verified + sharpened from Promise<unknown> t/3532,
  // required-ness verified t/3532 (mutual-assignability flip).
  listOrganizations: (filters?: { type?: string; pov?: string }) => Promise<Organization[]>;
  getOrganization: (id: string) => Promise<Organization>;
  getOrganizationsByPov: (pov: string) => Promise<Organization[]>;
  getOrganizationsByTopic: (topicRef: string) => Promise<Organization[]>;
  getOrganizationsByPolicy: (policyId: string) => Promise<Organization[]>;
  getOrganizationEdges: (orgId: string) => Promise<OrganizationEdge[]>;

  // Entity / ref resolution (t/1775, wired t/1809) — unconditionally implemented since;
  // required-ness verified t/3532.
  getEntity: (ref: string) => Promise<EntityDetail>;

  // Entity list/browser (t/1883) — unconditionally implemented since; required-ness
  // verified t/3532.
  listEntities: (query?: EntityListQuery) => Promise<EntitySummary[]>;

  // Container mentions (t/1901, wired t/1903) — unconditionally implemented since;
  // required-ness verified t/3532.
  getContainerMentions: (id: string) => Promise<ContainerMentions | null>;

  // User preferences (t/2117). Optional — wired by ElectronMain in t/2118.
  // Until then the bridge degrades gracefully (returns null / no-ops).
  getPreferences?: () => Promise<UserPreferences | null>;
  setPreferences?: (prefs: UserPreferences) => Promise<void>;

  // Deep-link URL
  getWebAppUrl?: () => Promise<string | null>;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
