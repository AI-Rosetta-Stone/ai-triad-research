# Repository Map

Auto-generated from import graph. Files ranked by import count within each directory (top 8 per directory — leaf components with no importers are omitted).

**Coverage:** taxonomy-editor + lib only. summary-viewer is NOT indexed here.

## ../lib/
- **userPreferencesSchema.ts** (6) — ViewModeSchema, ViewMode, UserPreferencesSchema, UserPreferences, DEFAULT_USER_PREFERENCES +1 more
- **npy.ts** (4) — parseNpy, extractNodeVectors, YIELD_EVERY_FLOATS, ExtractStats, extractNodeVectorsAsync
- **events-schema.ts** (1) — EventContext, DebateEngineStartedEvent, CoherenceComputedEvent, BdiEnrichmentEvent, DebateEngineErrorEvent +13 more
- **phase2Flags.ts** (1) — Phase2Flag, getFlagValue
- **telemetry-client.ts** (0) — TelemetryClient, getTelemetryClient, telemetryClient

## ../lib/ai-client/
- **types.ts** (45) — ToolDefinition, ToolCall, ToolResult, GenerateOptions, GeminiContentPart +15 more
- **registry.ts** (40) — PICKER_PURPOSES, PickerPurpose, PickerPurposeSource, ModelEntry, ModelPricing +36 more
- **index.ts** (22) — registerDynamicModels, withOverlayBaseUrl, getDynamicModels, clearDynamicModels, dynamicModelId +68 more
- **defaults.ts** (19) — DEFAULT_MODEL, DEFAULT_TEMPERATURE
- **apiKeyFallback.ts** (17) — GENERIC_FALLBACK_ENV, GENERIC_FALLBACK_BACKEND, LISTING_WARN, KeyRefusalKind, KeyRoutingRefusal +8 more
- **retry.ts** (16) — withTimeout, makeFetchSignal, parseRateLimitType, parseRateLimitHeaders, RetryConfig +4 more
- **usageRegistry.ts** (13) — UsageCallDeps, clearUsageRegistryCache, getUsage, listUsages, callByUsage
- **instrumentation.ts** (12) — readMetricsHeaders, utf8ByteLength, fetchWithDiagnostics

## ../lib/ai-client/providers/
- **stopReason.ts** (12) — normalizeStopReason
- **claude.ts** (7) — _resetClaudeSamplingMemoForTests, generateViaClaude, claudeOutputDiagnostics
- **gemini.ts** (7) — GEMINI_BASE, GEMINI_SAFETY_SETTINGS, toGeminiSchema, geminiOutputDiagnostics, generateViaGemini +2 more
- **ollama.ts** (5) — OLLAMA_BASE, resetOllamaFallbackWarning, isOllamaAvailable, generateViaOllama, OLLAMA_DEFAULT_BASE_URL +1 more
- **azure.ts** (4) — generateViaAzure
- **groq.ts** (4) — generateViaGroq
- **moonshot.ts** (4) — MOONSHOT_DEFAULT_MAX_TOKENS, MOONSHOT_REASONING_EFFORT, generateViaMoonshot
- **openai.ts** (4) — generateViaOpenAI

## ../lib/ai-config/
- **modelLiteralLint.ts** (5) — SUPPRESS_MARKER, MARKER_KINDS, MarkerKind, MarkerParse, SourceFile +9 more
- **codeReferencedModels.ts** (3) — CodeReferenceSource, CodeReferencedModelsFile, GENERATED_BY, REGENERATE_HINT, registeredLiteralIds +7 more
- **validate.ts** (3) — ValidatableRegistry, KNOWN_VERBATIM, CHAIN_EXEMPT_BACKENDS, findDanglingRefs, findChainlessDefaults
- **modelLiteralFiles.ts** (2) — collectProductionTsFiles

## ../lib/allowlist/
- **types.ts** (4) — AllowlistEntry, AdminAllowlistResponse, UserSession

## ../lib/brief/
- **types.ts** (30) — DeckSpecVersion, BriefPreset, ModelSource, DisagreementKind, FactCheckVerdict +25 more
- **pipeline.ts** (7) — BriefPipelineInput, BriefArtifact, BriefPipelineResult, runBriefPipeline
- **narrate.ts** (5) — NarrationInput, CheckerReport, NarrationResult, narrate
- **traceResolver.ts** (5) — buildTrace, resolveTrace, isResolvable
- **errorMapping.ts** (4) — codeForHardFailures
- **campCoverage.ts** (3) — expectedCamps, campOfTrace, campsCovered, missingCamps
- **extract.ts** (3) — ExtractOptions, extractDeckSpec, validateDeckSpec
- **verify.ts** (3) — VerifyInput, VerifyResult, verify

## ../lib/brief/render/
- **deckTheme.ts** (7) — CAMP_COLORS, CAMP_COLOR_FALLBACK, campColor, DeckTheme, HOUSE_THEME +1 more
- **slideModel.ts** (6) — SlideKind, TraceRef, CampCard, SlideBlock, SlideModel
- **index.ts** (4) — RenderInput, RenderResult, render, HOUSE_THEME, CAMP_COLORS
- **assemble.ts** (2) — AssembleResult, AssembleOptions, assemble
- **htmlRenderer.ts** (2) — renderHtml
- **normalizeOoxml.ts** (2) — reorderPresentationChildren, normalizePresentationOrder
- **pptxRenderer.ts** (2) — renderPptx
- **cli.ts** (1) — parseArgs, runCli

## ../lib/chat/
- **chatExportFormatters.ts** (2) — ChatExportEntry, ChatExportMode, ChatExportPov, ChatExportOptions, chatToMarkdown +4 more

## ../lib/claims/
- **documentEvidenceTypes.ts** (6) — EvidenceFormat, EvidenceStatus, Attribution, EvidenceSpan, LegacyPassage +6 more
- **jsonLinesBridge.ts** (5) — BridgeError, BridgeHandler, BridgeRequestError, handleLine, serveLines +2 more
- **documentEvidence.ts** (4) — RELATED_MIN_COSINE, evidenceFallbackCounts, clearEvidenceCache, getDocumentEvidence
- **claimIndex.ts** (3) — CLAIM_INDEX_DIM, CLAIM_INDEX_BUILDER_VERSION, DEFAULT_EMBEDDING_MODEL, IndexedClaim, ClaimHit +10 more
- **displaySpan.ts** (2) — displayEndOf
- **claimIndexCli.ts** (1) — readCurrentRunClaims, CliArgs, parseCliArgs, runClaimIndexCli

## ../lib/debate/
- **types.ts** (250) — 
- **errors.ts** (239) — ActionableError, errorMessage
- **taxonomyTypes.ts** (84) — Pov, Category, FallacyTier, IssueType, ClassificationMethod +38 more
- **aiAdapter.ts** (55) — GenerateOptions, AIAdapter, ExtendedAIAdapter, countTokens, createCLIAdapter
- **helpers.ts** (51) — generateId, nowISO, stripCodeFences, stripExcludes, sanitizeTurnSymbols +25 more
- **taxonomyLoader.ts** (39) — LineageCategoryData, NodeEmbedding, LoadedTaxonomy, ConflictFile, resolveRepoRoot +11 more
- **prompts.ts** (35) — _MUST_CORE_BEHAVIORS, _MUST_EXTENDED, _STEELMAN_INSTRUCTION, _PHASE_INSTRUCTIONS, _CONSTRUCTIVE_MOVES +5 more
- **debateGlossary.ts** (33) — GLOSSARY_MAX_ENTRIES, GLOSSARY_MAX_TERM_CHARS, GLOSSARY_MAX_ALIASES, GLOSSARY_MAX_DEFINITION_WORDS, GLOSSARY_MAX_BYTES +14 more

## ../lib/debate/__fixtures__/
- **debateGlossary.preLinkKinds.ts** (1) — GLOSSARY_MAX_ENTRIES, GLOSSARY_MAX_TERM_CHARS, GLOSSARY_MAX_ALIASES, GLOSSARY_MAX_DEFINITION_WORDS, GLOSSARY_MAX_BYTES +10 more

## ../lib/debate/aif/
- **caExtraction.ts** (3) — CrossAgentOpposition, CaFnMetrics, CaExtractionResult, extractCrossAgentOppositions
- **graph.ts** (2) — iNodeId, caNodeId, raNodeId, makeINode, makeCaNode +2 more
- **types.ts** (2) — INode, CaNode, RaNode, AifGraph
- **index.ts** (0) — iNodeId, caNodeId, raNodeId, makeINode, makeCaNode +3 more

## ../lib/debate/argumentNetwork/
- **utils.ts** (9) — effectiveCamp
- **attribution.ts** (5) — MAX_STORED_SECONDARY_REFS, capSecondaryRefs, ClaimAttributionResult, ClaimAttributionDecision, computeClaimTaxonomyAttribution
- **prompts.ts** (5) — PriorClaim, extractClaimsPrompt, classifyClaimsPrompt, formatArgumentNetworkContext, appendGroundingLine +2 more
- **ledger.ts** (2) — updateUnansweredLedger, formatUnansweredClaimsHint, formatSpecifyHint, formatConcessionCandidatesHint
- **processClaims.ts** (2) — BeliefVerification, RawExtractedClaim, ProcessClaimsOptions, ProcessClaimsInput, ProcessClaimsResult +1 more
- **strength.ts** (2) — NodeStrengthCategory, EdgeStrengthCategory, BdiTernary, BELIEF_SPECIFICITY_MAP, beliefVerificationToStrength +8 more
- **moves.ts** (1) — NormalizedMove, normalizeMove, normalizeMoves, getNextArgumentNodeNumber, assertUniqueArgumentNodeIds

## ../lib/debate/calibrationLogger/
- **schema.ts** (7) — CalibrationDataPoint, AifB5Metrics
- **extract-metrics.ts** (5) — computeUtilizationRates, computeValidationRates, computeAnStructuralMetrics, computeQbafConcordance, computeSituationAlignment +20 more
- **extract.ts** (5) — TerminationReason, deriveTerminationReason, extractCalibrationData
- **trustProjection.ts** (4) — RawMetric, projectTrust, getRawMetrics
- **history.ts** (3) — ParameterSnapshot, ParameterHistoryEntry, captureSnapshot, diffSnapshots, readParameterHistory +2 more
- **behaviourRevision.generated.ts** (2) — BEHAVIOUR_REVISION
- **behaviourRevisionFiles.ts** (2) — getBehaviourFiles
- **genBehaviourRevision.ts** (2) — normalizeSource, normalizeJson, normalizeFile, computeBehaviourRevision, BEHAVIOUR_REVISION

## ../lib/debate/claimExtractionPipeline/
- **context.ts** (7) — ClaimExtractionContext
- **gapAndDrift.ts** (3) — runGapInjection, computeResponsiveGap, runCrossCuttingProposalPass, runTaxonomyGapAnalysisPass, runSituationRefExtraction +7 more
- **nliDirectionGate.ts** (3) — buildNliNodeProp, resolveNliScriptPath, NliGateCounts, NliGateResult, runNliDirectionGate
- **extract.ts** (2) — extractClaims
- **helpers.ts** (2) — hashString, looksTruncated, detectSycophancy, runEvidenceQbaf, updateExtractionSummary

## ../lib/debate/claimMapping/
- **relation.ts** (10) — RELATIONS, Relation, MAX_WHY_WORDS, RELATION_SYSTEM_PROMPT, RELATION_FORMAT_SUFFIX +13 more
- **cache.ts** (4) — nodeHash, claimIdentity, RelationKeyParts, relationKey, CachedRelation +2 more
- **map.ts** (4) — MappableClaim, MapIndexLike, MapDeps, Faithfulness, MappedLink +3 more
- **retrieve.ts** (4) — ClaimHitLike, IndexedClaimLike, ClaimIndexLike, NodeQuery, RetrieveOptions +12 more
- **runner.ts** (4) — StopReason, RunnerDeps, RunnerOptions, NodeRun, RunSummary +6 more
- **cliArgs.ts** (2) — CliArgs, parseArgs
- **evidence.ts** (2) — EvidenceRef, EvidenceClaim, loadCanonical, sliceEvidence, createEvidenceReader
- **family.ts** (2) — modelFamily, assertDifferentFamily

## ../lib/debate/debateEngine/
- **internals.ts** (30) — LifecycleStage, DebateConfig, DebateProgress, DebateEngineInternals
- **taxonomyContext.ts** (9) — getNodeLabelMap, enrichTaxonomyRefs, findNodeMeta, routeTurnValidatorHints, getTaxonomyContext +8 more
- **modelResolution.ts** (5) — modelTierRank, resolveStageModel, recordRateLimit, noteCallFailure, clearRateLimitBackoff +3 more
- **embedTexts.ts** (4) — EmbedRoute, embedRoute, embedTexts, adapterEmbedder
- **adaptiveStaging.ts** (3) — _rescoreSituations, buildSignalContext, allPovsRespondedThisRound, recordSignalHistory, updatePeakTracker +1 more
- **context.ts** (3) — getCommitmentContext, getEstablishedPointsContext
- **backgroundIngestion.ts** (2) — resolveBackground
- **hydrateState.ts** (2) — hydrateModeratorState, hydratePhaseState

## ../lib/debate/debateEngine/phases/
- **narrativeVoicing.ts** (4) — runNarrativeVoicing, finalizeNarrativeReference, updateNarrativeSimilarity
- **opening.ts** (2) — runOpeningStatements
- **crossRespond.ts** (1) — runFixedCrossRespond, runAdaptiveCrossRespond, runCrossRespondRound
- **diversityInjection.ts** (1) — shouldTriggerDiversityRound, runDiversityRound
- **documentPreAnalysis.ts** (1) — runDocumentAnalysis
- **probingQuestions.ts** (1) — runProbingQuestions

## ../lib/debate/promptParity/
- **harness.ts** (19) — PromptCase, CaseMap, SNAPSHOT_DIR, serialise, snapshotPath +5 more
- **scenario.ts** (16) — CAMPS, Camp, LABELS, PERSONALITIES, ADDRESSED +16 more
- **registry.ts** (1) — ModuleCases, MODULES, PROMPT_DIR_MODULES

## ../lib/debate/promptParity/cases/
- **state.ts** (3) — SCOPE, EMPTY_SCOPE, withScope, cases, excluded
- **debateTitle.ts** (0) — cases, excluded
- **editPass.ts** (0) — cases, excluded
- **envelopes.ts** (0) — cases, excluded
- **glossary.ts** (0) — cases, excluded
- **inquiry.ts** (0) — cases, excluded
- **moderator.ts** (0) — cases, excluded
- **narrative.ts** (0) — cases, excluded

## ../lib/debate/prompts/
- **state.ts** (11) — PROMPT_VERSION, setPromptCompact, getPromptCompact, isCompactModel, setTopicScope +4 more
- **shared-helpers.ts** (10) — getCharacterBlock, extractSpeakerVocabulary, formatVocabularyExclusion, otherDebaters, formatDoctrinalBoundaries +8 more
- **inquiry.ts** (6) — SINGLE_RUN_CAVEAT, inquirySynthesisPrompt, formatGroundingContext
- **opening.ts** (6) — OpeningStagePromptInput, briefOpeningStagePrompt, planOpeningStagePrompt, draftOpeningStagePrompt, citeOpeningStagePrompt +1 more
- **shared-instructions.ts** (6) — MUST_CORE_BEHAVIORS, MUST_EXTENDED, PHASE_INSTRUCTIONS, CONSTRUCTIVE_MOVES, allInstructions +5 more
- **glossary.ts** (5) — GLOSSARY_PROMPT_VERSION, GLOSSARY_PASS_MAX_TERMS, glossaryPrompt, glossaryTermDraftPrompt
- **synthesis.ts** (5) — READER_TEXT_RULES, SELF_CONTAINED_NAMES_RULE, synthExtractPrompt, synthMapPrompt, synthEvaluatePrompt +14 more
- **narrative.ts** (4) — NarrativeVoicingMaterial, narrativeVoicingPrompt, narrativeVoicingDebaterBlock, NARRATIVE_CHECK_INSTRUCTION

## ../lib/debate/turnPipeline/
- **types.ts** (10) — normalizeDisagreementType, TurnPipelineInput, StageGenerateFn, EnvelopeGenerateFn, StageProgressFn +1 more
- **opening.ts** (8) — DEFAULT_BRIEF_TIMEOUT_MS, BRIEF_TIMEOUT_GROWTH, BRIEF_TIMEOUT_CAP_MS, briefTimeoutForAttempt, OPENING_TOTAL_STAGES +7 more
- **assemble.ts** (5) — extractDraftMeta, UNPARAGRAPHED_WARN_WORDS, warnUnparagraphed, stripLeadingHeadings, deduplicateStatement +1 more
- **runTurn-stages.ts** (5) — buildStageInput, parseStageResponse, tagProvenance, toPromptJson
- **runTurn.ts** (4) — AUTO_SPLIT_MIN_WORDS, keyPointText, runTurnPipeline
- **steelmanRefs.ts** (4) — offeredIdsOf, challengeToString, applyPlanSteelmanRefs, planForLaterStages, stripSteelmanIdsFromStatement +1 more
- **microFix.ts** (3) — trySpecificityMicroFix, tryInterventionMicroFix, tryDirectiveMicroFix, validateMicroFix, buildRepairBlock
- **repair.ts** (3) — normalizeSpeakerNames, splitIntoParagraphs, DraftField, ALL_DRAFT_FIELDS, classifyDraftHintFields +2 more

## ../lib/debate/turnValidator/
- **moves.ts** (4) — MOVE_CATALOG_RAW, resolveMoveName, MOVE_CATALOG, DISAGREEMENT_TYPES, isFillerRelevance
- **repair.ts** (3) — buildRepairPrompt, computeHedgeDensity, getHedgeThreshold
- **directiveCompliance.ts** (2) — DirectiveComplianceResult, checkDirectiveContentCompliance
- **config.ts** (1) — resolveTurnValidationConfig
- **core.ts** (1) — ValidateTurnParams, validateTurn
- **draftQuality.ts** (1) — DraftQualityResult, DraftQualityCheckOutput, parseDraftQualityResult
- **stageValidation.ts** (1) — StageValidationDetail, StageValidationResult, BoundaryConcessionResult, checkBoundaryConcession, classifyHintKey +3 more

## ../lib/debate/types/
- **session.ts** (32) — DialecticalScheme, ArgumentationScheme, TaxonomyRef, TranscriptEntry, CampNarrative +35 more
- **phase.ts** (16) — SpeakerId, LEGACY_SPEAKER_MAP, migrateSpeakerId, normalizeActivePovers, DebatePhase +14 more
- **convergence.ts** (10) — ConvergenceSignals, ProcessRewardEntry, CruxResolutionState, CruxStateTransition, TrackedCrux +5 more
- **argumentNetwork.ts** (9) — DocumentINode, DocumentTensionPoint, DocumentAnalysis, ArgumentNetworkNode, ClaimTaxonomyAttribution +4 more
- **factVerdict.ts** (9) — FactVerdict, FACT_VERDICTS, normalizeVerdict
- **pipeline.ts** (9) — TurnStageId, TurnStageConfig, StageDiagnostics, PromptComponentChars, StageProvenance +12 more
- **synthesis.ts** (7) — DebateSessionSummary, FactDiscrepancy, FactCheckResult, ArgumentAttack, SupportLink +14 more
- **moderator.ts** (5) — UnansweredClaimEntry, DriftSnapshot, ClaimDriftEntry, PerClaimDriftSnapshot, ClaimOutcome +27 more

## ../lib/dictionary/
- **types.ts** (20) — CampOrigin, CoinageStatus, ColloquialStatus, ConfidenceLevel, StandardizedTerm +14 more
- **loader.ts** (10) — DictionaryLoader, createLoader
- **quotation.ts** (4) — QuotationSpan, QuotationParseResult, QuotationParseError, parseQuotationMarkers, isInsideQuotation +1 more
- **render.ts** (2) — renderDisplay, reverseRender, buildReverseMap
- **lint.ts** (1) — lintDictionary, lintText, lintNodes
- **index.ts** (0) — DictionaryLoader, createLoader, renderDisplay, reverseRender, buildReverseMap +6 more

## ../lib/diff/
- **lineDiff.ts** (1) — DiffLine, DiffResult, lineDiff

## ../lib/edges/
- **mergeEdgesPreservingRationale.ts** (5) — EdgesData, ABSENT_BASELINE, EdgeMergeWarn, mergeEdgesPreservingRationale
- **serializeEdges.ts** (5) — serializeEdgesJson
- **stripEdgeRationale.ts** (2) — stripEdgeRationale

## ../lib/electron-shared/
- **modelDiscovery.ts** (12) — ModelEntry, AIModelsConfig, BackendResult, RefreshResult, ModelDiscoveryDeps +21 more
- **safeId.ts** (11) — SAFE_ID_RE, isSafeId, assertSafeId, assertContainedIn
- **embeddingIO.ts** (5) — EmbeddingNode, EmbeddingsFile, EmbeddingIODeps, createEmbeddingIO
- **refreshPolicy.ts** (3) — PolicyModel, PolicyConfig, Family, familyOf, CODE_LITERAL_SLOT +17 more
- **introCopy.ts** (2) — INTRO_EYEBROW, INTRO_TITLE, IntroSegment, INTRO_CODA, INTRO_TAGLINE_LINES +18 more
- **resolveRepoRootForApp.ts** (2) — resolveRepoRootForApp
- **diagnosePython.ts** (1) — diagnosePythonEmbeddings
- **modelsDrift.ts** (1) — DRIFT_BACKENDS, envLoadApiKey, redactKeys, DriftReport, assessDrift +2 more

## ../lib/electron-shared/components/
- **ErrorBoundary.tsx** (2) — default
- **ResizeHandle.tsx** (0) — default

## ../lib/electron-shared/hooks/
- **useResizablePanes.ts** (0) — useResizablePanes

## ../lib/electron-shared/perspectiveProfiles/
- **index.ts** (1) — PERSPECTIVE_ORDER, PerspectiveCamp, SKEPTIC_VARIANTS, SkepticVariant, PerspectiveProfile +8 more

## ../lib/electron-shared/utils/
- **searchRegex.ts** (1) — CoreSearchMode, buildSearchRegex
- **errorMessages.ts** (0) — mapErrorToUserMessage
- **validatedIpc.ts** (0) — validatedHandle, noArgs, oneString, twoStrings, stringArray +8 more

## ../lib/embeddings/
- **similarity.ts** (15) — cosineSimilarity
- **onnxEmbedding.ts** (11) — EMBEDDING_DIM, setSessionThreadOptions, warmup, tryWarmup, isReady +5 more
- **offThreadEmbedding.ts** (8) — EmbeddingWorkerLike, EmbeddingWorkerFactory, poolStats, configureEmbeddingWorkerPool, computeEmbeddingsOffThread +8 more
- **embeddingResolver.ts** (4) — EmbeddingFallback, resolveEmbeddings
- **embeddingInput.ts** (3) — INVALID_EMBEDDING_INPUT_CODE, assertEmbeddingTexts

## ../lib/entities/
- **types.ts** (21) — EntityRefKind, EntityRef, parseEntityRef, isEntityRefKind, EntityType +14 more
- **aliasScan.ts** (9) — AliasSource, AliasMatcher, AliasHit, makeAliasMatcher, buildAliasMatchers +3 more
- **aliasPolicy.ts** (8) — AliasPolicy, MatchMode, ALIAS_POLICY, MASK_CHAR, maskText +3 more
- **entityVectors.ts** (7) — EntityVectorRecord, EntityVectorStored, ENTITY_EMBEDDINGS_SCHEMA_VERSION, nameVectorOf, computeEntityVectorSourceHash
- **lowerSameLength.ts** (5) — lowerSameLength
- **nameResolver.ts** (5) — ENTITY_RESOLUTION_MIN_COSINE, ENTITY_RESOLUTION_MARGIN, normalizeName, NameQuery, ApprovedEntityView +3 more
- **rankSimilarEntities.ts** (5) — RankableEntityView, SimilarEntityCandidate, SimilarEntityRanking, SIMILAR_ENTITIES_DEFAULT_K, rankSimilarEntities
- **mentionTypes.ts** (4) — MentionProvenance, ContainerId, Mention, ContainerMentions, EntityMentionsFile

## ../lib/extraction/
- **claimJudge.ts** (10) — FAIL_LABELS, FailLabel, MAX_REASON_WORDS, JUDGE_SYSTEM_PROMPT, JUDGE_FORMAT_SUFFIX +26 more
- **extractDocumentText.ts** (8) — extractDocumentText
- **isolatedParse.ts** (7) — ISOLATED_TIMEOUT_MS, CHILD_HEAP_MB, MAX_REPLY_CHARS, resolveFromModule, unpackedPathForTest +10 more
- **types.ts** (3) — DocumentExtractionResult, DocumentExtractionCode, extractionErrorStatus
- **claimJudgeGate.ts** (2) — GateItem, GateItemsFile, DetailEntry, GateResult, gateItemsOf +1 more
- **claimJudgeCli.ts** (1) — CliDeps, runCli
- **extractDocx.ts** (1) — extractDocxText
- **extractHtml.ts** (1) — decodeHtmlEntities, extractHtmlText, htmlToTextLinear, htmlTitleLinear

## ../lib/extraction/isolated/
- **parseCore.d.mts** (0) — MAX_PDF_PAGES, PDF_TIME_BUDGET_MS, PDF_MEMORY_BUDGET_BYTES, MAX_REPLY_CHARS, defaultMemory +4 more
- **textCore.d.mts** (0) — plainTextFromBytes, htmlTextFromBytes, decodeEntities, htmlToTextLinear, htmlTitleLinear

## ../lib/flight-recorder/
- **index.ts** (318) — getGlobalRecorder, setGlobalRecorder, clearGlobalRecorder, FlightRecorder, Dictionary +8 more
- **flightRecorder.ts** (10) — FlightRecorder
- **types.ts** (6) — EventType, EventLevel, ErrorCategory, FlightRecorderEvent, RecordInput +11 more
- **dictionary.ts** (4) — Dictionary
- **redact.ts** (3) — redactString, redactFieldValue, redactRecord
- **ringBuffer.ts** (3) — RingBuffer
- **serializer.ts** (3) — serializeDump
- **flightRecorderRedact.ts** (2) — redactDumpText

## ../lib/inquiry/
- **schema.ts** (26) — INQUIRY_SCHEMA_VERSION, FidelitySchema, Fidelity, CampSchema, Camp +43 more
- **index.ts** (20) — parseInquiryResult, isTerminalStatus, deriveTruncation, TRUNCATION_REASONS, inquiryToJson +13 more
- **jobStatus.ts** (9) — TRUNCATION_REASONS, InquiryPipelineStage, InquiryJobStatus, isTerminalStatus, deriveTruncation +3 more
- **fieldClassification.ts** (5) — Surface, Disposition, FieldPath, CLASSIFICATION, includedFields +1 more
- **parse.ts** (5) — parseInquiryResult
- **publicShare.ts** (5) — PUBLIC_INQUIRY_SHARE_VERSION, PublicInquiryShareSchema, PublicInquiryShare, PublicInquiryShareReadSchema, PublicInquiryShareRead +2 more
- **inquiryExport.ts** (4) — InquiryExportOptions, inquiryToMarkdown, inquiryToPrintHtml, ExportableInquiryResult, exportableResult +2 more
- **gatedFields.ts** (3) — ShownCampVerdict, ShownDirectAnswer, ShownQuestionDrift, withoutGatedCampFields, shownDirectAnswer +1 more

## ../lib/inquiry/__fixtures__/
- **validResult.ts** (6) — makeValidResult, makeOnQuestionResult, makeDriftedResult

## ../lib/linkTargets/
- **types.ts** (10) — LINK_KINDS, LinkKind, LinkItem, RegistryResult, LinkRegistrySources +3 more
- **addEntry.ts** (7) — LinkPaths, AddInput, AuditEvent, AddOptions, AddKind +12 more
- **rejectedMatches.ts** (7) — RejectableEntity, RejectedMatch, rejectedNameMatches
- **index.ts** (6) — entityToItem, orgToItem, termToItem, lineageToItem, lineageItemsFromFile +20 more
- **items.ts** (6) — entityToItem, orgToItem, termToItem, lineageRowDescription, lineageToItem +1 more
- **fileOps.ts** (4) — sha256Hex, LockOptions, withLock, FILE_CHANGED_CODE, fileChangedError +4 more
- **loadLinkRegistries.ts** (3) — loadLinkRegistries, fileLinkSources
- **reverseAdd.ts** (3) — InboundLink, ReverseDeps, ReverseSelector, ReverseOptions, ReverseResult +1 more

## ../lib/linkTargets/__fixtures__/
- **dataRoot.ts** (4) — ORG_TEMPLATE, COINAGE_LOG, TestRoot, makeDataRoot

## ../lib/oped/
- **types.ts** (36) — OpEdParams, OpEdSoulProvenance, OpEdGroundingRef, OpEdMember, OpEdStageName +6 more
- **generate.ts** (9) — GenerateOpEdRequest, OpEdGeneratorDeps, OpEdProgressEvent, opedSoulProvenance, OpEdTagPlan +6 more
- **outletBands.ts** (7) — OutletBandStyle, OutletBand, OUTLET_BANDS, resolveOutletBand
- **schemas.ts** (7) — PovKeySchema, OpEdParamsSchema, OpEdGroundingRefSchema, OpEdStageSchema, OpEdMemberSchema +3 more
- **loadOutlets.ts** (4) — validateOutletsData, loadOutletsData
- **communityStrip.ts** (3) — stripOpEdStagesForCommunity
- **opedGuards.ts** (3) — FABRICATED_LEDE_GUARD
- **promptLoader.ts** (3) — SourceBrief, PromptContext, AssembledPrompt, loadPromptTemplate, loadAndAssemblePrompt +5 more

## ../lib/organizations/
- **types.ts** (5) — Pov, PovAlignmentTier, PovStance, TopicEngagement, PolicyEngagement +8 more

## ../lib/policy/
- **registryRecount.ts** (4) — POLICY_POV_FILES, PolicyPovFile, PolicyRegistry, PolicyPovFileData, RecountUpdate +6 more
- **types.ts** (4) — PolicyAction

## ../lib/sanitize/
- **stripSensitiveKeys.ts** (5) — SENSITIVE_KEYS, SECRET_PREFIX_RE, stripSensitiveKeys
- **repairSnapshotMojibake.ts** (4) — MojibakedVariant, SnapshotRepairResult, repairSnapshotMojibake
- **contentSanitizerCore.ts** (3) — MAX_SANITIZE_INPUT, SanitizeWarning, SanitizeWarn, sanitizeText

## ../lib/schema/
- **povTags.ts** (20) — POV_BY_ID_PREFIX, PovNameSchema, PovName, POV_TAG_ID_PATTERN, TagModeSchema +16 more
- **checkSchemaDrift.ts** (6) — RecordAttribute, RecordNodeField, SchemaRecord, ExtractedAttribute, Extracted +4 more
- **extractors.ts** (5) — extractZodVocab, hasVocabFence, extractPromptVocab, TAXONOMY_NODE_FILES, extractCorpusValues
- **povTagProposals.ts** (5) — PROPOSAL_STATUSES, ProposalStatus, PovTagProposal, PovTagProposalsFile, ValueBasis +8 more
- **povTagScan.ts** (1) — TaggedNode, OrphanScanResult, readTaxonomyNodes, readRegistryFile, scanPovTagOrphans +1 more
- **promptWriterGuard.ts** (1) — controlledVocabFields, WRITER_REGISTRY, COMPANION_EXEMPT, PromptFile, PromptClass +5 more
- **issueTypes.ts** (0) — IssueType, ISSUE_TYPES, IssueTypeLabel, IssueTypeLabelRegistry, issueTypeLabels +2 more

## ../lib/search/
- **tavily.ts** (3) — TavilySearchResult, TavilySearchResponse, TavilySearchOptions, tavilySearch, buildSearchAugmentedPrompt

## ../lib/sourceIndex/
- **types.ts** (24) — Verbatim, SourceReference, NodeSourceIndex, SourceCardMeta, SourceProvenanceEntry +17 more
- **verbatim.ts** (8) — verbatimSpans, formatVerbatim, formatVerbatimDisplay, previewVerbatim, comparisonText
- **evidenceUnion.ts** (5) — evidenceKey, evidenceNearEqual, EvidenceField, EvidenceLink, SummaryLike +14 more
- **sourcesIndexSchema.ts** (2) — SourcesIndexProvenanceEntry, SourcesIndexEntry, SourcesIndexFile, SOURCES_INDEX_SCHEMA_VERSION, SOURCES_INDEX_FILENAME

## ../lib/test-support/
- **dataRootGuard.ts** (4) — DATA_ROOT_TEST_WRITE_TOKEN, DATA_ROOT_GUARD_INSTALLED_TOKEN, DATA_ROOT_GUARD_HITS_FILE_ENV, DATA_ROOT_LIVEFIRE_DIR, DATA_ROOT_TEST_WRITE_BLOCKED_TOKEN +9 more
- **dataRootGuardGlobalSetup.ts** (1) — DATA_ROOT_GUARD_SUMMARY_TOKEN, MAX_LISTED_TARGETS, DataRootGuardSummary, summarizeGuardHits, default

## ../lib/topic/
- **schema.ts** (6) — TOPIC_PACK_FORMAT, TOPIC_ERROR_CODES, TopicErrorCode, TOPIC_ID, CAMP_KEY +16 more
- **context.ts** (3) — BDI_CATEGORIES, CampInfo, PersonaFile, TopicContext, assertPackPath +2 more
- **parse.ts** (3) — MIGRATIONS, TopicIssue, TopicParseResult, parseTopicManifestResult, parseTopicManifest
- **builtinAi.ts** (2) — BUILTIN_AI_MANIFEST
- **index.ts** (2) — MIGRATIONS, parseTopicManifest, parseTopicManifestResult, BDI_CATEGORIES, assertPackDir +9 more
- **jsonSchema.ts** (2) — generateTopicJsonSchema
- **reader.ts** (2) — TopicReader, createFsTopicReader, createBackendTopicReader
- **loader.ts** (1) — TOPIC_MANIFEST_FILE, TOPIC_MANIFEST_UNAVAILABLE, TopicWarnLevel, TopicLoaderOptions, TopicLoadOptions +3 more

## ../lib/translation/
- **types.ts** (6) — TranslationConfidence, TranslationMethod, PhraseMatch, SenseSignal, TranslationRecord +8 more
- **ensemble.ts** (4) — EnsembleInput, EnsembleOutput, resolveWithEnsemble
- **llmFallback.ts** (4) — LlmFallbackInput, LlmFallbackResult, LlmAdapter, FALLBACK_PROMPT_PATH, fallbackPromptTemplate +4 more
- **locator.ts** (4) — locateOccurrences
- **containment.ts** (2) — words, stem, containsPhrase, matchingPhrases, ContainmentVerdict +1 more
- **phraseMatch.ts** (2) — tokenSortRatio, jaccardSimilarity, levenshteinRatio
- **validationScore.ts** (2) — DEFAULT_ENSEMBLE, DEFAULT_ROUTING, CI_LEVEL, DEFAULT_SEED, PhraseMatcher +22 more
- **cli.ts** (1) — TranslationBridgeDeps, createTranslationBridge, onnxModelId, ExecutionProvider, applyExecutionProvider +3 more

## ../lib/url-fetch/
- **fetchUrlForPrompt.ts** (7) — normalizeIp, isPrivateIp, htmlToText, fetchUrlForPrompt, fetchUrlForPromptBinary
- **extractHttpUrls.ts** (3) — extractHttpUrls
- **types.ts** (3) — UrlFetchFailureReason, UrlFetchResult, UrlFetchBinaryResult, UrlFetchOptions

## src/main/
- **fileIO.ts** (28) — loadDataConfig, isDataAvailable, getDataRootPath, validateDataRoot, setDataRootPath +49 more
- **debateGlossaryTypes.ts** (10) — LoadedDebateGlossary, SavedDebateGlossary, SimilarEntitySuggestion, SimilarEntitiesResult, GlossaryDraftRequest +9 more
- **embeddings.ts** (9) — electronFetch, warmupEmbeddingModel, disposeEmbeddingModel, getEmbeddingInfo, computeEmbeddings +19 more
- **apiKeyStore.ts** (5) — loadApiKeys, removeApiKey, storeApiKey, migrateToSingleKey, loadApiKey +9 more
- **debateIO.ts** (4) — DebateSessionSummary, listDebateSessions, loadDebateSession, saveDebateSession, deleteDebateSession +4 more
- **modelConfigCache.ts** (4) — resolveModelEntry, resolveDebateTierModel, getMainRegistry, resetModelMapCache
- **electronAIAdapter.ts** (3) — makeElectronAIAdapter
- **glossarySimilarEntities.ts** (3) — EntityEmbeddingsFile, SimilarEntityDeps, findSimilarEntities

## src/main/ipc/
- **trustedHandle.ts** (21) — configureTrustedPages, assertTrustedSender, trustedHandle, trustedOn, awaitTrustedReply
- **refreshModelsRequestSchema.ts** (3) — refreshModelsRequestSchema, RefreshModelsRequestInput
- **communitySubmitSchema.ts** (2) — COMMUNITY_SUBMISSION_TYPES, communitySubmitPayloadSchema
- **prefsHandlers.ts** (2) — prefsFilePath, registerPrefsHandlers
- **aiHandlers.ts** (1) — registerAiHandlers
- **apiKeyHandlers.ts** (1) — registerApiKeyHandlers
- **briefExportHandlers.ts** (1) — registerBriefExportHandlers
- **chatHandlers.ts** (1) — registerChatHandlers

## src/renderer/
- **constants.ts** (8) — TOAST_DURATION_SUCCESS, TOAST_DURATION_ERROR, TOAST_DURATION_INFO, TOAST_DURATION_FEEDBACK
- **App.tsx** (1) — TABS_WITH_OWN_TOOLBAR_PANE, tabNeedsToolbarFallback, App
- **lib-timeout-setup.ts** (1) — ProvidedContext, LIB_TEST_TIMEOUT_MS, LIB_HOOK_TIMEOUT_MS, isLibTestFile

## src/renderer/bridge/
- **index.ts** (172) — api, setActiveDebateId, isElectronMode, emitBriefTimeout, emitBriefRetriesExhausted
- **web-bridge.ts** (43) — setActiveDebateId, fetchWithSessionRecovery, emitBriefTimeout, emitBriefRetriesExhausted, api +8 more
- **types.ts** (36) — RefreshModelsRequest, RefreshModelsResponse, GroundingSegment, SourceDocumentResolution, SearchGrounding +55 more
- **debateGlossaryTypes.ts** (22) — LoadedDebateGlossary, LinkTargetRow, LinkTargetGroup, LinkTargetSearchRequest, LinkTargetSearchResult +11 more
- **clientBuild.ts** (18) — CLIENT_BUILD_HEADER, clientBuildId, withClientBuild
- **resilience.ts** (13) — EndpointCategory, CircuitState, ThrottleState, ResilienceStatus, CircuitOpenError +11 more
- **anonLimit.ts** (10) — AnonLimitCode, AnonRefusal, FreePoolDebateCode, anonRefusalFromBody, anonRefusalOf +11 more
- **sourceAccess.ts** (6) — isSignInRequiredError, isAuthRefusalError, SnapshotResult, snapshotOrSignIn

## src/renderer/components/
- **homeReplay.ts** (7) — HomeReplayRow, HomeReplaySource, HOME_REPLAY_MIN_TURNS, HOME_REPLAY_SESSION_KEY, isHomeReplayCandidate +9 more
- **PublicInquiryShareContent.tsx** (4) — PublicInquiryShareContent
- **inquiryTagScopeText.ts** (2) — TagMode, ResolvedTag, ResolvedAppliedTag, TagScopeLines, inquiryTagScopeLines
- **PublicPovView.tsx** (2) — PublicPovNode, nodeIdFromSharePath, PublicPovView
- **RosettaStoneTab.tsx** (2) — RosettaStoneTab
- **InquiryTagScope.tsx** (1) — InquiryTagScope
- **PerspectiveStrip.tsx** (1) — PERSPECTIVE_STRIP_HEADING, PERSPECTIVE_STRIP_LEAD, PerspectiveStrip
- **PolicyRecountNotice.tsx** (1) — policyRecountNoticeText, PolicyRecountNotice

## src/renderer/components/PovProgression/
- **PovProgressionView.tsx** (3) — PovProgressionView
- **PovProgressionWindow.tsx** (0) — PovProgressionWindow

## src/renderer/components/__fixtures__/
- **publicInquiryShareDoc.ts** (1) — UNTAGGED_SHARE

## src/renderer/components/analysis/
- **engagementTree.ts** (6) — TreeNode, WireEngagementNode, WireEngagementCategory, WireEngagementCamp, WireEngagementTree +16 more
- **FallacyPanel.tsx** (6) — FallacyPanel, FallacyDetailPanel
- **PolicyAlignmentSection.tsx** (5) — POLICY_ALIGNMENT_SECTION_ID, POLICY_ALIGNMENT_HEADING_ID, PolicyUsage, SharedPolicy, PovFiles +2 more
- **AnalyticsDashboard.tsx** (3) — AICostBreakdown, AICostAggregate, fmtEventDurationSeconds, AnalyticsDashboard
- **chartTooltip.tsx** (3) — ChartTip, useChartTooltip, ChartTooltipLayer
- **ConvergenceSignalsPanel.tsx** (3) — ConvergenceSignalsPanel
- **NeutralEvaluationPanel.tsx** (3) — NeutralEvaluationPanel
- **ParameterHistoryPanel.tsx** (3) — ParameterHistoryPanel

## src/renderer/components/chat/
- **ChatTab.tsx** (9) — CHAT_IN_PLACE_HINT_STORAGE_KEY, ChatTab, CommunityChatDetail
- **PromptsPanel.tsx** (8) — PromptsPanel, PromptDetailPanel
- **ChatWorkspace.tsx** (6) — CHAT_HOW_METHODS_LINKS, TaxonomyRefsSection, ChatWorkspace
- **PromptDiffTree.tsx** (4) — DiffViewMode, ValidationDetail, DirectiveCompliance, StageValidation, QualityCheck +6 more
- **ChatTagPicker.tsx** (3) — seatTagLabel, tagBlockedReason, ChatTagPicker
- **CommentHighlights.tsx** (3) — CommentHighlightedText, CommentOverlay, useEntryCommentCount, useHasCommentHighlights
- **CommentSidebar.tsx** (3) — CommentSidebar
- **NewChatDialog.tsx** (3) — NewChatDialog

## src/renderer/components/community/
- **CommunityLibrary.tsx** (5) — CommunityItem, RemoveConfirmPopover, CommunityCard, CommunityLibrary
- **AnonymousBanner.tsx** (2) — ANONYMOUS_NOTICE_DISMISSED_KEY, AnonymousBanner

## src/renderer/components/communityDraft/
- **CommunityDraftView.tsx** (2) — draftIdFromPath, CommunityDraftView
- **draftCopy.ts** (2) — formatExpiry, noticeText, droppedText, waitPhrase, SIGN_IN_TEXT +7 more

## src/renderer/components/conflict/
- **ConflictDetail.tsx** (4) — ConflictDetail
- **ConflictInstanceForm.tsx** (2) — ConflictInstanceForm, newEmptyInstance
- **conflictMeta.ts** (2) — earliestInstanceDate, campColorVarForNodeId
- **ConflictNoteForm.tsx** (2) — ConflictNoteForm, newEmptyNote
- **ConflictsPanel.tsx** (2) — linkedNodeIds, conflictsForNode, ConflictsPanel
- **EditableField.tsx** (2) — EditableFieldType, EditableFieldOption, EditableFieldProps, EditableField
- **InlineConfirm.tsx** (2) — InlineConfirmProps, InlineConfirm
- **linkedItemPreview.tsx** (2) — SelectedLinkedItem, toggleLinkedSelection, LinkedItemPreviewProps, LinkedItemPreview

## src/renderer/components/conflict/edit-conflicts/
- **nodeConflictsApi.ts** (4) — NodeConflict, NodeConflictsResponse, DISABLED_NODE_CONFLICTS, getNodeConflicts
- **EditConflictBadge.tsx** (2) — EditConflictBadge
- **useNodeConflicts.ts** (2) — UseNodeConflicts, useNodeConflicts

## src/renderer/components/debate/
- **DebateTab.tsx** (15) — resolveExportLoader, DebateTab, DebateConfigSection, CommunityConfigSection
- **SituationDetail.tsx** (9) — SituationDetail, CrossCuttingDetail
- **SeatTagPicker.tsx** (5) — PovName, registryOrNull, seatTagLabel, seatTagRefusal, seatTagIssueMessage +1 more
- **debateSessionTypes.ts** (4) — SessionRowData
- **DebateGettingStarted.tsx** (3) — DebateStarter, DEBATE_STARTERS, DebateGettingStarted
- **debateLibraryConfig.tsx** (3) — DebateStatusToken, debatePhaseToStatusToken, renderDebateBadges, formatDebateDate, renderDebateDate +8 more
- **NewDebateAnon.tsx** (3) — ANON_PRESET_LINE, ANON_CUSTOMISE_LINE, ANON_PRESET_LOCKED_TIME, isAnonLockedPreset, AnonPresetNote +3 more
- **NewDebateDialog.tsx** (3) — DialecticalStyle, PRESET_DEFAULTS, NewDebateDialog

## src/renderer/components/debate-diagnostics/
- **diagnosticsRegistry.tsx** (11) — DiagnosticsGroup, DiagnosticsSectionId, DIAGNOSTICS_GROUP_HEADERS, HOSTED_DIAGNOSTICS_EXPOSURE, DiagnosticsSectionHostProps +7 more
- **entryDetail.tsx** (7) — EntryDetailHostProps, HOSTED_ENTRY_ENGINE_TABS, ENTRY_TABS, ENGINE_DETAILS_NOTE, isEntryTab +2 more
- **diagnosticsSectionBody.tsx** (1) — SectionSpec, DiagnosticsSectionBody
- **EntryDetailHost.tsx** (0) — EntryDetailHost
- **index.ts** (0) — DiagnosticsWindow, DiagnosticsPanel, DiagnosticsChatSidebar, DIAGNOSTICS_SECTIONS, DIAGNOSTICS_GROUP_HEADERS +9 more

## src/renderer/components/debate-diagnostics/chat/
- **DiagnosticsChatSidebar.tsx** (2) — NavigateCommand, DiagnosticsChatSidebar
- **index.ts** (0) — DiagnosticsChatSidebar

## src/renderer/components/debate-diagnostics/panel/
- **helpers.tsx** (6) — speakerLabel, CollapsibleSection
- **OverviewView.tsx** (4) — getStoredPlainDescription, OverviewView
- **EntryView.tsx** (3) — EntryView
- **VerificationSection.tsx** (3) — VerificationSectionProps, VerificationSection
- **WhatIfSection.tsx** (3) — WhatIfSection
- **DocumentCoverageSection.tsx** (2) — DocumentCoverageSection
- **DiagnosticsPanel.tsx** (1) — DiagnosticsPanel
- **index.ts** (0) — DiagnosticsPanel, EntryView, OverviewView, WhatIfSection, DocumentCoverageSection +3 more

## src/renderer/components/debate-diagnostics/window/
- **helpers.tsx** (22) — DiagSearchContext, speakerLabel, AifBadge, TrafficLight, CopyButton +5 more
- **types.ts** (21) — OverviewTab, EntryTab, AgentUtilityLocal, UtilitySnapshot, UTILITY_WEIGHTS +1 more
- **EntryDetailRouter.tsx** (6) — EntryDetailRouterProps, EntryDetailRouter
- **OverviewTabRouter.tsx** (6) — OverviewTabRouter
- **publicProjection.ts** (5) — PublicExtractionTrace, GapLayer, PublicGapAnalysis, publicExtractionTraces, hasDiagnosticsExtraction +4 more
- **useDiagnosticsState.ts** (5) — handleTabNav, useDiagnosticsState, DiagnosticsState
- **entryDerivations.ts** (3) — deriveProxiedModeratorTrace
- **loadTaxNodes.ts** (3) — loadTaxNodesData, loadPolicyData, loadEdgesData

## src/renderer/components/debate-diagnostics/window/entry-tabs/
- **CitationsTab.tsx** (2) — CitationsTabProps, CitationsTab
- **ClaimsTab.tsx** (2) — ClaimsTabProps, ClaimsTab
- **DetailsTab.tsx** (2) — DetailsTabProps, DetailsTab
- **DraftTab.tsx** (2) — DraftTabProps, DraftTab
- **EvidenceTab.tsx** (2) — EvidenceTabProps, EvidenceTab
- **ExclusionGuardTab.tsx** (2) — ExclusionGuardTabProps, ExclusionGuardTab
- **AffectTab.tsx** (1) — AffectTabProps, AffectTab
- **BriefTab.tsx** (1) — BriefTabProps, BriefTab

## src/renderer/components/debate-diagnostics/window/overview-tabs/
- **AdaptiveStagingTab.tsx** (2) — AdaptiveStagingTab
- **ArgStrengthTab.tsx** (2) — ArgStrengthTab
- **ArgumentNetworkTab.tsx** (2) — ArgumentNetworkTab, collectConfidenceImpacts
- **normalizeHistory.ts** (2) — normalizeWeightHistory, needsHistoryNormalizing, warnNormalizedHistory, resetHistoryWarning
- **EmotionalRegisterTab.tsx** (1) — EmotionalRegisterTab
- **ExtractionPublicPanel.tsx** (1) — ExtractionPublicPanel
- **GapsCountsOnly.tsx** (1) — GapsCountsOnly
- **ReflectionsTab.tsx** (1) — ReflectionsTab

## src/renderer/components/debate-diagnostics/window/shared/
- **constants.ts** (12) — SUPPRESSION_REASON_TOOLTIPS, AIF_TOOLTIPS, POV_NODE_COLOR, nodeIdColor, DEBATER_COLORS +5 more
- **VerdictChip.tsx** (6) — Verdict, VerdictChip, mapOutcomeToVerdict
- **INodeRow.tsx** (3) — subScoreTip, INodeRow, SUB_SCORE_TIPS, BELIEF_KEYS
- **OverflowMenu.tsx** (3) — OverflowItem, OverflowMenu
- **ScoreBadge.tsx** (3) — ScoreBadge
- **ScoreBreakdown.tsx** (3) — ScoreBreakdown, OutcomeBadge
- **ArtifactBlock.tsx** (2) — ArtifactBlock
- **CommitmentsPanel.tsx** (2) — CommitmentsPanel

## src/renderer/components/debate-workspace/
- **utils.ts** (26) — getPolicyAction, groundingLabel, GROUNDING_COLORS, STRENGTH_BAND, pctFmt +33 more
- **SynthesisPanel.tsx** (16) — SectionKey, SynthesisPanelViewProps, SynthesisPanelView
- **whyGrounding.ts** (14) — UNKNOWN_NODE_LABEL, CATEGORY_ORDER, CATEGORY_LABEL, WHY_CAMPS, groupsOf +6 more
- **TaxonomyRefs.tsx** (13) — CoverageBadge, BdiGroundingView, TaxonomyRefsSection
- **turnCollapse.ts** (13) — OPEN_NEWEST_TURNS, COLLAPSE_ABOVE_TURNS, turnsOf, turnIdsOf, collapsedByDefault +8 more
- **StatementCard.tsx** (12) — PhaseTransitionCard, PhaseHairline, HighlightedText, EntryDeleteControls, EntryCommentBadge +3 more
- **synthesisFind.ts** (12) — SynthesisTab, synthesisFindTexts, synthesisFindOffsets
- **debateViews.ts** (10) — DebateView, DEBATE_VIEWS, VIEW_LABEL, tierOfView, parseView +10 more

## src/renderer/components/debate-workspace/TopicCritique/
- **constants.ts** (4) — DIMENSION_LABELS, DIMENSION_TOOLTIPS, RATING_COLORS
- **CritiqueColumn.tsx** (2) — CritiqueColumn
- **RadarChart.tsx** (2) — RadarChart
- **TopicCritiqueCard.tsx** (2) — TopicCritiqueCard
- **index.ts** (0) — RadarChart, CritiqueColumn, TopicCritiqueCard, DIMENSION_LABELS, DIMENSION_TOOLTIPS +1 more

## src/renderer/components/debate-workspace/glossary/
- **types.ts** (26) — GLOSSARY_LIMITS, countWords
- **GlossaryContext.tsx** (25) — GlossaryState, useGlossary, useGlossaryEntry, GlossaryProvider
- **editorLogic.ts** (20) — turnLabel, formatTurns, fromTurnsParts, appearsInLine, WordTone +16 more
- **matcher.ts** (12) — normTerm, turnsMentioning, findGlossaryMatches, mergeGlossaryLayers
- **GlossaryTermView.tsx** (11) — scrollToTurn, EntityMentionTerm, orgRefs, OrganizationMentionTerm, GlossaryTermView
- **glossaryBridge.ts** (10) — SimilarEntity, GlossaryBridge, glossaryBridge
- **linkPickerLogic.ts** (10) — KIND_LABEL, GROUP_LABEL, REASON_LABEL, ROWS_PER_GROUP, ROWS_IN_ALL +9 more
- **glossarySlice.tsx** (7) — useGlossarySlicer, GlossaryText

## src/renderer/components/edge-browser/
- **SearchPreview.tsx** (7) — SearchPreview
- **EdgeDetailPanel.tsx** (5) — useEdgeRationale, EdgeDetailPanel
- **RelatedEdgesPanel.tsx** (3) — RelatedEdgesPanel
- **SearchPanel.tsx** (3) — TaxonomyInputArea, SearchPanel
- **EdgeBrowser.tsx** (2) — EdgeBrowser
- **FindBar.tsx** (1) — FindBar
- **SearchBar.tsx** (1) — SearchBar
- **SimilarSearchPanel.tsx** (1) — SimilarSearchPanel

## src/renderer/components/home/
- **homeDebateData.ts** (5) — HomeDebate, formatHomeDate, toHomeDebate, loadHomeDebate
- **homeFeatured.ts** (5) — HOME_FEATURED_COUNT, FeaturedRow, FeaturedCard, shuffled, pickFeatured
- **featuredEditorLogic.ts** (4) — FEATURED_MAX, EditorRow, EditorModel, buildEditorModel, orderedSelection +4 more
- **homeSlots.ts** (4) — HOME_UPDATE_SLOT_ID, HOME_PERSPECTIVES_ID
- **useHomeConfig.ts** (3) — HomeConfig, readHomeConfig, useHomeConfig
- **featuredConfigApi.ts** (2) — CONFLICT_MESSAGE, PERMISSION_MESSAGE, SAVE_FAILED_MESSAGE, ConfigSnapshot, SaveOutcome +3 more
- **FeaturedEditor.tsx** (2) — FeaturedEditor
- **HideOnHome.tsx** (2) — HideOnHome

## src/renderer/components/inquiry/
- **inquiryDisplay.ts** (5) — CAMP_LABELS, FIDELITY_LABELS, FIDELITY_DESCRIPTIONS, trustVerdictLabel, STAGE_META +5 more
- **inquiryDraft.ts** (5) — saveInquiryDraft, takeInquiryDraft
- **DirectAnswer.tsx** (4) — agreementLabel, shownDebatedTopic, DirectAnswerBlock, DebatedTopicLine
- **InquiryShareDialog.tsx** (3) — InquiryShareDialog
- **GroundingSection.tsx** (2) — GroundingSection
- **InquiryGettingStarted.tsx** (2) — QUESTION_STARTERS, useInquiryIntroDismissed, InquiryGettingStarted
- **InquiryHowSection.tsx** (2) — InquiryHowSection
- **InquiryRunningPanel.tsx** (2) — InquiryRunningPanel

## src/renderer/components/navigation/
- **LocationBar.tsx** (4) — LocationBar
- **LocationBarHost.tsx** (4) — LocationBarHost
- **PlaceIcons.tsx** (4) — DisabledPlaceIcon, DisabledShareIcon, AddressShareButton, PublishShareButton, NewWindowIcon
- **LocationBarShareButton.tsx** (3) — LocationBarShareButton
- **backAction.ts** (2) — historyButtonName, BackAction, backAction
- **breadcrumbFit.ts** (2) — FitInput, FitPlan, roles, planBreadcrumb, useBreadcrumbFit
- **RunToastHost.tsx** (2) — RunToastHost
- **CollapsedCrumbsMenu.tsx** (1) — CollapsedCrumbsMenu

## src/renderer/components/opeds/
- **OpEdTab.tsx** (8) — opEdLibDate, opEdVoicesLabel, formatLibDate, opEdCommunityAuthor, exportOpEdSet +2 more
- **povResolve.ts** (6) — resolvePovMetaKey, resolvePovMeta, resolveCampKey
- **NewOpEdSource.tsx** (4) — SourceMode, DocumentState, DocumentChoice, SOURCE_MODES, fileNameOf +9 more
- **OpEdCampTags.tsx** (4) — OpEdCampTags
- **opedTagScopeText.ts** (4) — tagLabelFor, opedTagScopeText, opedCommunityTagText
- **anonOpEdCopy.ts** (3) — ANON_RETENTION_LINE, ANON_ONE_VOICE_LINE, ANON_MAX_WORDS, ANON_WORD_CAP_NOTE, anonBand +5 more
- **documentPickError.ts** (3) — SCANNED_PDF_LINE, appFaultLine, isAppFaultLine, documentPickErrorLine, dropRefusalLine
- **OpEdReader.tsx** (3) — WHY_TOP, sortByRelevance, OpEdReader

## src/renderer/components/organizations/
- **OrganizationDetail.tsx** (2) — OrgLogo, RelationshipSection, OrganizationDetail
- **organizationEdgeGroups.ts** (2) — EdgePeer, groupVisibleEdges
- **StakeholderSection.tsx** (2) — StakeholderSection
- **OrganizationsTab.tsx** (0) — OrganizationsTab

## src/renderer/components/perspectiveProfile/
- **openPerspectiveProfile.ts** (11) — PerspectiveProfileRequest, openPerspectiveProfile, closePerspectiveProfile, usePerspectiveProfileRequest
- **PerspectiveProfileHost.tsx** (7) — PerspectiveProfileHost
- **ProfileLink.tsx** (2) — howTheyArgueLine, ProfileLink
- **PerspectiveProfileDialog.tsx** (1) — PerspectiveProfileDialogProps, PerspectiveProfileDialog

## src/renderer/components/policy/
- **SourcesPanel.tsx** (4) — NodeSources, __resetSourcesCacheForTests, shortUrl, SourcesPanel
- **sourceGrouping.ts** (3) — STANCE_ORDER, GroupableRef, DocumentGroup, GroupingOptions, groupByDocument +3 more
- **PhrasesPanel.tsx** (2) — __resetPhrasesCacheForTests, PhrasesPanel
- **PolicySourcesPanel.tsx** (2) — PolicySourceReference, PolicySourcesPanel, getPolicySourceIndex
- **SourceCard.tsx** (2) — safeExternalUrl, SourceCard
- **SourcesSortControl.tsx** (2) — SOURCES_SORT_STORAGE_KEY, useSourcesSortMode, SourcesSortControl
- **sourceRefText.ts** (1) — referenceLine

## src/renderer/components/settings/
- **HelpDialog.tsx** (7) — OVERVIEW_TAB_ITEMS, OVERVIEW_PANEL_ITEMS, OVERVIEW_TAB_DESCRIPTIONS, OVERVIEW_PANEL_DESCRIPTIONS, overviewPlatformBadge +2 more
- **ApiKeyDialog.tsx** (4) — ApiKeyDialog
- **ApiKeyErrorMessage.tsx** (4) — ApiKeyErrorMessage
- **SettingsDialog.tsx** (4) — verifyFailureLine, SettingsDialog
- **GeminiOnboardingModal.tsx** (3) — GeminiOnboardingModal
- **AdminPanel.tsx** (2) — AdminPanel
- **CommunityReviewViewer.tsx** (2) — CommunityReviewViewerProps, CommunityReviewViewer
- **FirstRunDialog.tsx** (2) — FirstRunDialog

## src/renderer/components/shared/
- **useDialog.ts** (39) — useFocusTrap, UseDialogOptions, UseDialogResult, useDialog
- **TheoryLink.tsx** (35) — buildDocUrl, humanizeDocName, TheoryLinkProps, TheoryLink, DocLink
- **LibraryListPage.types.ts** (17) — LibraryVariant, LibraryColumn, LibraryExportFormat, LibraryEditModeAction, LibraryRowEditAction +3 more
- **CampGlyph.tsx** (13) — CampKey, CampGlyph, povToCamp
- **DescriptionToggle.tsx** (12) — DescriptionMode, useDescriptionMode, resolveDescription, DescriptionToggle
- **EmptyState.tsx** (10) — EmptyState
- **mentionText.ts** (9) — ContainerField, ReconstructedContainer, NodeContainerSource, reconstructNodeContainer, reconstructSeiContainer +2 more
- **ToolbarPaneRenderer.tsx** (9) — isFullWidthPanel, ToolbarPaneRenderer, PhoneToolClose

## src/renderer/components/support/
- **CaseDetail.tsx** (1) — CaseDetail
- **MyCases.tsx** (1) — MyCases
- **SupportCaseForm.tsx** (1) — SupportCaseForm

## src/renderer/components/sync/
- **GitProgressBanner.tsx** (4) — GitProgressBanner
- **TaxonomyDiffPanel.tsx** (3) — NodeFieldChange, NodeDiffEntry, FileNodeDiff, NodeDiffResponse, TaxonomyDiffPanel
- **TaxonomyUpdateToast.tsx** (3) — TaxonomyUpdatedEvent, TaxonomyUpdateToast
- **RebaseConflictModal.tsx** (2) — RebaseConflictModal
- **SaveBar.tsx** (2) — SaveBar
- **SaveConflictBanner.tsx** (2) — SaveConflictBanner
- **SyncDiagnosticsDialog.tsx** (2) — SyncDiagnosticsDialog
- **UnsyncedChangesDrawer.tsx** (2) — UnsyncedChangesDrawer

## src/renderer/components/taxonomy/
- **TaxonomyRefDetail.tsx** (17) — TaxRefNode, TaxRefEdge, TaxRefPolicy, TaxRefPolicyReferencingNode, TaxonomyRefDetail +1 more
- **NodeDetail.tsx** (9) — NodeDetail, SourceDocumentViewer
- **DebateTestedChip.tsx** (5) — computeSha256, DebateTestedChip, NodeStatusBadge, DEBATE_TESTED_TIER_LABELS, DEBATE_TESTED_TIER_COLORS
- **GraphAttributesPanel.tsx** (4) — ConfidenceCell, RankedSelectCell, GraphAttributesPanel
- **QbafOverlay.tsx** (4) — QbafClaimBadge, QbafScoreSlider, QbafEdgeIndicator, QbafSummary
- **NodeTree.tsx** (3) — SortMode, ClusterGroup, getOrderedNodeIds, NodeTree
- **PovTab.tsx** (3) — PovTab
- **PovTagEditor.tsx** (3) — PovTagEditor

## src/renderer/data/
- **promptCatalog.ts** (12) — PromptGroup, DataSourceId, PromptCatalogEntry, PROMPT_CATALOG
- **navConfig.ts** (11) — RosetteIcon, NavAction, NavTier, NavGroup, NavItem +7 more
- **lineageCategories.ts** (10) — LineageCategory, L2Category, getL2Categories, getLineageMapping, isLineageDataLoaded +11 more
- **lineageLookup.ts** (10) — initLineageData, isLineageDataInitialized, getAllLineages, canonicalizeLineageKey, LineageLookupResult +3 more
- **epistemicTypeInfo.ts** (4) — AttributeInfoLink, AttributeInfo, EPISTEMIC_TYPES
- **debateProtocols.ts** (2) — 
- **fallacyInfo.ts** (2) — FallacyEntry, FALLACY_CATALOG
- **emotionalRegisterInfo.ts** (1) — EMOTIONAL_REGISTERS

## src/renderer/hooks/
- **useFeatureFlags.ts** (35) — useFeatureFlagStore, useFlag
- **useAuthStatus.ts** (27) — AuthInfo, QuotaLimits, UserProfile, useAuthStatus, useUserProfile
- **useCommunityStore.ts** (23) — CommunityItem, CommunityChat, CommunityDebate, CommunityInquiry, Submission +1 more
- **useChatStore.ts** (21) — streamChatWithProgress, chatSoul, chatTagSelection, chatErrorText, waitForTaxonomy +4 more
- **useInquiryStore.ts** (18) — InquiryScreen, DEFAULT_FIDELITY, emptyStageTimings, observeStatus, useInquiryStore
- **useBreakpoint.ts** (16) — Breakpoint, useBreakpoint
- **useSettingsDialog.ts** (14) — SettingsSection, useSettingsDialog
- **useResizablePanel.ts** (11) — useResizablePanel, useResizableRightPanel, useResizableVerticalSplit

## src/renderer/hooks/useDebateStore/
- **types.ts** (18) — DebateStore, ReflectionEdit, ReflectionTagCheck, ReflectionDecision, ReflectionResult +1 more
- **store.ts** (8) — COMMUNITY_READ_ONLY_BLOCKED_ACTIONS, useDebateStore, initDebateSessions
- **index.ts** (0) — useDebateStore, initDebateSessions

## src/renderer/hooks/useDebateStore/shared/
- **guards.ts** (23) — isDailyLimitError, DAILY_LIMIT_MESSAGE, isBillingFailure, isPauseError, pauseMessageFor +11 more
- **generation.ts** (14) — phaseGuardedSet, generateTextWithProgress, summarizeTranscriptEntry, routeTurnValidatorHintsIntoSuggestions, getSourceEvidenceIndex +3 more
- **rateLimitRetry.ts** (13) — SHORT_429_MAX_WAIT_S, SHORT_429_MAX_RETRIES, shortRetryAfterS, abortableSleep, Short429RetryOptions +3 more
- **debateRunLease.ts** (10) — LeaseHolder, RunLease, AcquireResult, RunLeaseEvent, getRunLeaseWindowId +8 more
- **diagnostics.ts** (10) — recordSignalHistory, getSignalValue, movingAverageSignal, resetSignalHistory, _gapInjectionCount +5 more
- **modelConfig.ts** (9) — getSpeakerModel, resolveBriefModel, getCritiqueModel, getConfiguredModel
- **taxonomyContext.ts** (9) — resetDoctrinalAnchoringCache, loadSyntheticVectors, enrichPolicyRefs, getAllKnownNodeIds, getSelectableNodeIds +12 more
- **compressionTrigger.ts** (8) — isPublishedCommunityCopy, isCompressionDue

## src/renderer/hooks/useDebateStore/slices/
- **debatePhaseSlice.ts** (3) — DebatePhaseSlice, createDebatePhaseSlice, _Set, _Get, _AiPover +5 more
- **argumentNetworkSlice.ts** (2) — ArgumentNetworkSlice, createArgumentNetworkSlice
- **clarificationSlice.ts** (2) — ClarificationSlice, createClarificationSlice
- **configSlice.ts** (2) — ConfigSlice, createConfigSlice
- **debateLoopSlice.ts** (2) — DebateLoopSlice, createDebateLoopSlice
- **debateReflectionSlice.ts** (2) — DebateReflectionSlice, assignProvisionalWeight, ApplyRefusal, reflectionTagArgs, createDebateReflectionSlice
- **explorationSlice.ts** (2) — ExplorationSlice, createExplorationSlice, EXPLORATION_PRESET
- **openingAnchorQuestion.ts** (2) — openingAnchorQuestion

## src/renderer/hooks/useTaxonomyStore/
- **superseded.ts** (30) — PovKey, HeldNode, HeldByPov, EMPTY_HELD, isSupersededNode +14 more
- **types.ts** (7) — TaxonomyStore, ToolbarPanel
- **index.ts** (1) — useTaxonomyStore, initAIModels, backendForModel, backendForModelWithFallback, isKnownBackend +6 more
- **store.ts** (1) — useTaxonomyStore

## src/renderer/hooks/useTaxonomyStore/slices/
- **settingsSlice.ts** (9) — ColorScheme, AIBackend, AIModelEntry, AI_BACKENDS, MODELS_BY_BACKEND +17 more
- **taxonomyDataSlice.ts** (9) — PolicyReferencingNode, PinnedData, PolicyRegistryEntry, CruxExternalEvidence, AggregatedCrux +4 more
- **staleBranchHint.ts** (5) — markNodesAsBaseline, isBaselineNode, baselineNodeFor, __resetBaselineNodesForTests, untouchedNodeIds +15 more
- **analysisSlice.ts** (4) — AnalysisElement, AnalysisSlice, createAnalysisSlice
- **searchSlice.ts** (3) — SearchMode, SearchSlice, createSearchSlice
- **loadNormalize.ts** (2) — normalizeLoadedPovFile
- **reloadKeepingEdits.ts** (2) — ConflictKind, MergeConflict, MergeCounts, MergeResult, mergeNodes +6 more
- **analysisInputs.ts** (1) — NodeCritiqueInputs, buildNodeCritiqueInputs, ConflictCluster, conflictMaxClusters, cleanLabelJson +6 more

## src/renderer/lib/
- **analyticsEmitter.ts** (12) — resolveAnalyticsUser, initAnalytics, trackTabSwitch, trackNodeSelect, trackPanelOpen +14 more
- **pollGate.ts** (11) — POLL_IDLE_MS, shouldPoll, setViewerAnonymous, isViewerAnonymous, pollGateEnabled +4 more
- **clientConfig.ts** (10) — ClientConfig, getClientConfig, isClientConfigInitialized, onClientConfigRefresh, initClientConfig +1 more
- **flightRecorderInit.ts** (9) — AUTH_IDENTITY_WAIT_MS, initFlightRecorder, isDumpInProgress, triggerManualDump, dumpOnReactError
- **bandColor.ts** (5) — BandEntry, bandColor, CONFIDENCE_BANDS, RISK_BANDS, BUDGET_BANDS +1 more
- **parseHash.ts** (3) — parseHashParams
- **dumpRedaction.ts** (2) — redactDumpForSharing
- **dwellTracker.ts** (2) — SubjectType, CloseReason, EngagementThresholds, Subject, DwellDetail +8 more

## src/renderer/navigation/
- **types.ts** (28) — HistoryEntry, NavHistory, Crumb, PlaceTool, PlaceInfo
- **toolMemory.ts** (20) — ToolId, LibraryVariantKey, TOOL_NAMES, QUICK_PASS_MS, ToolState +26 more
- **shareProvider.ts** (13) — ShareProvider, registerShareProvider, getShareProvider, PlacePublisher, registerPlacePublisher +2 more
- **restore.ts** (12) — restorePath, goToPath
- **subscriber.ts** (12) — setRestoringFlag, getRestoringFlag, expectReplace, onNavAnchor, SubscribableStore +7 more
- **navHistory.ts** (8) — WebHistory, MemoryHistory
- **navNotice.ts** (8) — NAV_NOTICE_TTL_MS, NavNotice, postNavNotice, subscribeNavNotice, dismissNavNotice +1 more
- **runningSignal.ts** (8) — RunningToolId, RunOutcome, RunCompletion, registerRun, isElsewhere +6 more

## src/renderer/prompts/
- **debate.ts** (12) — 
- **argumentNetwork.ts** (6) — 
- **chat.ts** (4) — CHAT_MODE_TEMPERATURE, chatSystemPrompt, chatOpeningPrompt, chatContinuationPrompt
- **research.ts** (4) — researchPrompt, conflictResearchPrompt
- **analysis.ts** (3) — distinctionAnalysisPrompt, NodeCritiqueContext, nodeCritiquePrompt, reflectionNodeEnrichmentPrompt, clusterLabelPrompt
- **vernacular.ts** (2) — VERNACULAR_MODEL, VERNACULAR_TEMPERATURE, VERNACULAR_TIMEOUT, VERNACULAR_VERSION, vernacularPrompt
- **aphorism.ts** (1) — APHORISM_MODEL, APHORISM_TEMPERATURE, APHORISM_TIMEOUT, aphorismPrompt
- **newDebateDialog.ts** (1) — generateDebateTitlePrompt

## src/renderer/routing/
- **appRoutes.ts** (4) — AppRoute, ROOT_ROUTE, CHAT_ROUTE, CHAT_ITEM_ROUTE, DEBATE_ROUTE +10 more
- **useAppRoute.ts** (1) — useAppRoute

## src/renderer/store/
- **preferencesStore.ts** (41) — NodeDetailTabGroup, resetAnonymousSkipLoggedForTests, usePreferencesStore

## src/renderer/types/
- **debate.ts** (148) — 
- **taxonomy.ts** (92) — PovTaxonomyFile, SituationsFile, CrossCuttingFile, ConflictStance, ConflictInstance +11 more
- **chat.ts** (12) — ChatMode, ChatEntry, ChatSession, ChatSessionSummary, CHAT_MODE_INFO
- **validation.ts** (3) — Verdict, SecondaryRef, GoldenClaim, GoldenSetFile, ValidationResult +5 more
- **electron.d.ts** (0) — ElectronAPI

## src/renderer/utils/
- **errorMessages.ts** (29) — MapErrorOptions, mapErrorToUserMessage
- **scrollWithin.ts** (28) — ScrollBlock, scrollerOf, scrollersOf, targetScrollTop, scrollWithin
- **taxonomyContext.ts** (13) — 
- **syncApi.ts** (12) — SyncStatus, OverlayCommitStatus, overlayConflictPaths, ResyncMode, CreatePrSuccess +33 more
- **humanizeSpeakers.ts** (9) — humanizeSpeakerIds
- **regeneratePlainDescription.ts** (9) — PlainDescriptionProvenance, PlainDescriptionUpdates, isProtectedPlainDescription, isRegenerateDisabled, regeneratePlainDescription +3 more
- **anonRouteGate.ts** (8) — skipForAnonymous, resetAnonRouteGateForTests
- **policyRecount.ts** (6) — PolicyBearingNode, buildPolicyIdBaseline, affectedPolicyIds, PolicyRecountNotice, PolicyCountUpdates +2 more

## src/server/
- **logger.ts** (154) — RequestContext, runWithRequestContext, getRequestId, getRequestContext, generateRequestId +10 more
- **config.ts** (74) — resolveProjectRoot, loadDataConfig, getDataRoot, resolveDataPath, getStateRoot +37 more
- **httpKit.ts** (58) — Handler, dropStackFields, json, SerializeStats, concatChunked +20 more
- **runtimeConfig.ts** (28) — TierConfig, FreeTierConfig, RuntimeConfig, HOME_FEATURED_MAX, KNOWN_BACKENDS +12 more
- **httpCookies.ts** (9) — parseCookies
- **featureFlags.ts** (8) — FlagDef, FlagAuditEntry, FlagUserContext, evaluateScope, PERMANENT_FLAGS +10 more
- **readOnlyGuard.ts** (4) — getReadOnlyPrincipalEntries, clearReadOnlyCacheForTesting, isEnvReadOnlyPrincipal, isMutatingApiRoute, resolveReadOnlyFlag +1 more
- **flightRecorderDumps.ts** (3) — MAX_DUMP_GROUPS, MAX_DUMP_BYTES, DumpIndexEntry, dumpOwnerTag, dumpOwnerOf +11 more

## src/server/ai/
- **aiBackends.ts** (20) — BackendAvailability, computeAvailableBackends, setDebateTemperature, getDebateTemperature, GenerateTextProgress +37 more
- **proxyTiers.ts** (11) — TierLevel, TierLimits, ResolvedTier, isBackendAllowed, parseFreeTierKeys +8 more
- **linkRegistries.ts** (5) — REGISTRY_UNAVAILABLE, LinkRegistryReaders, ServerLinkRegistries, loadServerRegistries, productionLinkRegistryReaders +1 more
- **providerErrors.ts** (5) — extractProviderReason, deriveKeyErrorMessage, isContextTooLongError, is429Error, retryAfterMs +4 more
- **freePoolBudgetGate.ts** (3) — FREE_POOL_CALL_TOKEN_ESTIMATE, FREE_POOL_EXHAUSTED_MESSAGE, FREE_POOL_UNAVAILABLE_MESSAGE, FREE_POOL_DEBATE_LIMIT_MESSAGE, FreePoolGateResult +16 more
- **freePoolKeyAccess.ts** (3) — FREE_POOL_REGION_ERROR, FreePoolKeyResult, getFreePoolKeys
- **fsCache.ts** (3) — readFileWithMtime
- **opedAdapter.ts** (3) — OPED_CHARGE_USER_BUCKET_WITHOUT_USAGE, OpEdPoolFunding, WebOpEdAdapterOptions, PricedUsage, toPricedUsage +2 more

## src/server/community/
- **community.ts** (25) — getAdminUsers, isAdminStableId, isAdmin, validateAdminEntries, collectAllNodeIds +24 more
- **debatePublicAdditions.ts** (8) — PublishedIds, STORED, PublishedOrStored, MAX_FIELD_BYTES, getPublicProjectionDegradedCount +11 more
- **analytics.ts** (4) — AnalyticsEvent, AnalyticsExclusionOptions, AiCostBucket, AiCostSummary, QueryResult +19 more
- **communityCleanupCliArgs.ts** (4) — CliArgs, makeArgs, loadRecord, installPseudonymKey, recordLine
- **communityGlossaryWrite.ts** (4) — transcriptSha, CommunityGlossaryPlanItem, CommunityGlossaryPlan, planCommunityGlossary, readRawCommunityDebates +4 more
- **argumentNetworkProjection.ts** (3) — projectArgumentNetwork, projectTopic, projectContextSummaries, SYNTHESIS_MAX_BYTES, projectSynthesis +4 more
- **communityGlossaryApplyRun.ts** (3) — insideAGitRepo, parseApplyFile, RunSummary, exitCodeFor, accountNameOf +6 more
- **communityOpedShares.ts** (3) — CommunityShareEntry, getCommunityOpedShareEntry, mintCommunityOpedShare, revokeCommunityOpedShare

## src/server/community/admin/
- **reviewRegistry.ts** (7) — registerReviewHandler, getReviewHandler, listReviewHandlers, clearReviewHandlers, requireAdmin +5 more
- **types.ts** (5) — ReviewDomain, ReviewItem, ReviewAction, ReviewStats, ReviewDomainHandler
- **calibrationHandler.ts** (1) — calibrationReviewHandler
- **communityReviewHandler.ts** (1) — communityReviewHandler

## src/server/config/
- **chatShareConfig.ts** (2) — CHAT_SHARE_CONFIG
- **debateShareConfig.ts** (2) — DEBATE_SHARE_CONFIG

## src/server/routes/
- **context.ts** (48) — ServerCtx
- **adminGate.ts** (8) — requireAdminOrOperator, localDerivedId, isOwnSignedInId, forbid
- **generationContext.ts** (7) — ResolvedTier, keyTierFields, resolveGenerationContext, enforceBackendAllowed, enforceAnonDebateGate
- **glossary.ts** (5) — GlossaryStore, GlossaryDraftArgs, GlossaryDraftResult, SimilarEntity, SimilarEntitiesResult +10 more
- **corpusAssemblyCache.ts** (4) — AssembledCorpus, corpusEmbed, getAssembledCorpus, __resetCorpusCacheForTest
- **dailyTokenGate.ts** (4) — getDailyTokenBudget, enforcedBudgetSettings, dailyTokenBudgetHealth, _setDailyTokenBudgetForTest, assumedOutputCapTokens +11 more
- **anonDebateLimits.ts** (3) — ANON_DEBATE_PROTOCOL, ANON_DEBATE_MAX_ROUNDS_PER_PHASE, anonDebateMaxDebaterEntries, ANON_DEBATE_MAX_TOTAL_ENTRIES, anonDebateLimitsConfig +16 more
- **glossaryValidation.ts** (3) — GLOSSARY_MAX_SOURCE_TURNS, GLOSSARY_MAX_BODY_BYTES, GlossaryProblem, GlossaryValidation, validateGlossaryEntries +9 more

## src/server/scripts/
- **migrateUserContentToBlob.ts** (0) — MigrationSummary, MigrateOptions, collectUserContentPaths, migrateUserContent

## src/server/security/
- **userContext.ts** (77) — UserContext, runWithUser, getCurrentUser, getCurrentUserId, getStorageUserId +10 more
- **rateLimiter.ts** (21) — RateCheckResult, checkRequestRate, checkRate, TOKEN_MILESTONES, recordTokenUsage +3 more
- **accessControl.ts** (15) — invalidRouteParam, expiredAuthCookies, isValidAnonSessionId, resolveAnonSessionId, anonymousSessionCookies +11 more
- **anonSessionSigning.ts** (8) — ANON_SESSION_SECRET_MIN_BYTES, setAnonSessionSecret, clearAnonSessionSecret, anonSessionSigningReady, deriveCommunityPseudonymKey +2 more
- **contentSanitizer.ts** (5) — SANITIZE_WALL_BUDGET_MS, withSanitizeBudget, sanitizeUserText, sanitizeDeep, MAX_SANITIZE_INPUT
- **githubAppAuth.ts** (5) — SyncCredentials, setRuntimeCredentials, clearRuntimeCredentials, getRepoSlug, getTokenExpiryMs +4 more
- **quotas.ts** (5) — QuotaLimits, getQuotaLimits, QuotaCheckResult, checkQuota
- **anonGetAllowlist.ts** (3) — AnonGetClass, AnonGetEntry, ANON_GET_ROUTES, routePatternMatches, classifyAnonGet +11 more

## src/server/storage/
- **fileIO.ts** (71) — setBackend, getBackend, setTaxonomyBackend, setUserContentBackend, getUserContentBackend +91 more
- **storageBackend.ts** (23) — WriteIfAbsentResult, StorageBackend
- **baseBranchRef.ts** (10) — BASE_BRANCH_REF, baseBranchForLogs
- **debateStore.ts** (8) — _resetWarnedDuplicateIdsForTest, dedupeDebateEntries, isDebateIndexSchemaStale, listDebateSessionsMeta, listDebateSessions +16 more
- **gitBlobSha.ts** (8) — gitBlobSha
- **githubAPIBackend.ts** (8) — GitHubAPIBackend, SHARED_OVERLAY_RELIST_MS, BASE_BRANCH_REF
- **userContentContainer.ts** (7) — DEFAULT_USER_CONTENT_CONTAINER, userContentContainer, isUserContentContainerConfigured
- **overlayCommitScheduler.ts** (6) — OverlayCommitResult, OverlayCommitOutcome, OVERLAY_COMMIT_BUSY_RETRY_MS, OverlayCommitStatus, SHARED_STATUS_TTL_MS +9 more

## src/server/support/
- **types.ts** (3) — CaseStatus, CasePriority, Attachment, CaseResponse, SupportCaseSystemInfo +7 more
- **supportStore.ts** (2) — attachmentBlobPath, createCase, getCase, listCasesForUser, listAllCases +6 more

