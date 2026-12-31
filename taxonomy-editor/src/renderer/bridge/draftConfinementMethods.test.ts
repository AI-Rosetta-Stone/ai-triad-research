// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3823: every bridge method is either held to the draft's company or listed here as unable to send debate text to an
// AI. A new method fails this test until someone decides which it is.
import { describe, it, expect } from 'vitest';
import types from './types.ts?raw';
import { ALWAYS_OFF, KEPT_TO_COMPANY } from './draftConfinement';

/** Can reach an AI, and why it needs no rule. */
const SAFE_WITH_REASON: Record<string, string> = {
  startChatStream: 'the debate chat refuses it before asking; the Chat screen sends what the person types there',
  createOpEdSet: 'writes from the source the person picks in the op-ed screen, not from the open debate',
  startInquiry: 'takes the question typed in the inquiry screen, not the open debate',
  discoverSources: 'searches for sources; takes nothing from a debate',
  updateNodeEmbeddings: 'embeds taxonomy node text only',
  updateSyntheticEmbeddings: 'embeds the synthetic corpus only',
  planTopicCommand: 'topic setup; takes nothing from a debate',
  runTopicCommand: 'topic setup; takes nothing from a debate',
  requestReExtractClaims: 'a message to the main window, whose own calls come through this gate',
};

/** Reads, writes, windows, files, accounts: no AI call takes its input. */
const NO_AI = `
  getPreferences setPreferences getTaxonomyDirs getActiveTaxonomyDir setTaxonomyDir loadTaxonomyFile loadTaxonomyFileForEdit loadTaxonomyFilesForEdit
  taxonomyFilesInUse listReflectionReviews readReflectionReview decideReflectionReview acceptReflectionReview undoReflectionReview saveTaxonomyFile
  loadPolicyRegistry recountPolicyMembers loadLineageCategories logNodeDeletion loadLineageInfo loadEdges loadEdgesForEdit getAlignedItems getEdgeDetail
  updateEdgeStatus swapEdgeDirection bulkUpdateEdges saveEdges buildNodeSourceIndex buildPolicySourceIndex getNodeSources getDocumentEvidence
  getCorpusSourceCount loadConflictFiles loadConflictFilesForEdit loadConflictClusters loadAggregatedCruxes addCruxEvidence removeCruxEvidence
  saveConflictFile createConflictFile deleteConflictFile loadSummary loadSnapshot resolveSourceDocument getSourceCard listOllamaModels
  getOllamaLoadedModels isDataAvailable getDataRoot getCopyStatus cloneDataRepo setDataRoot pickDirectory checkDataUpdates pullDataUpdates
  getChangedFiles loadPovTagProposals reviewPovTagProposal getFileDiff loadAIModels checkAnonymousSession refreshAIModels validateApiKey
  verifyStoredKeys setApiKey addApiKey removeApiKey getApiKeys deleteApiKey deleteAllApiKeys hasApiKey getAvailableBackends getApiKeySummary
  exportKeysForSharing importKeysFromSharing onChatStreamChunk onChatStreamDone onChatStreamError onChatStreamUrlMetadata onChatStreamGenerationContext
  setDebateTemperature getProxyTier getProxyUsage getTopicPersonas getOpenTopic topicList topicPickFolder topicSwitch topicForget topicShowFolder
  topicNewPlace topicNewChangePlace topicNewCreate getSourceMarks loadSourceEvidenceIndex loadDocTitles loadGreatestHits getSourceEvidence
  getDebateQuotaStatus listDebateSessions listDebateSessionsMeta loadDebateSession saveDebateSession saveDebateDelta deleteDebateSession
  exportDebateToFile getDebateLeadImage loadDebateComments saveDebateComments loadDebateGlossary saveDebateGlossary searchLinkTargets
  getGlossaryLinkCapabilities getInquiry listInquiries exportInquiryToFile shareInquiry unshareInquiry loadCommunityInquiry renameInquiry deleteInquiry
  getBriefExportJob listBriefExports downloadBriefArtifact deleteBriefExport printBriefToPdf uploadBriefTemplate listBriefTemplates deleteBriefTemplate
  listOpEdSets loadOpEdSet saveOpEdSet deleteOpEdSet cancelTopicCommand readTopicSetupFlow readTopicSetupScope readTopicSetupSubtopics
  readTopicSetupCamps isTopicSetupSourceOnly setUnloadReason setTopicDraftWaiting setSaveRunning onClosingAfterSave readTopicSetupSeeds
  readTopicSetupVoices readTopicSetupTestDebate isPowerShellAvailable onTopicCommandProgress canReadWebLinks cancelOpEdSet onOpEdProgress shareOpEdSet
  unshareOpEdSet shareCommunityOpEd listChatSessions loadChatSession saveChatSession deleteChatSession shareChat unshareChat exportChatToFile
  harvestCreateConflict harvestAddDebateRef harvestUpdateSteelman harvestAddVerdict harvestQueueConcept harvestSaveManifest loadDictionary listProposals
  saveProposal readPsPrompt listPsPrompts readResearchFile writeResearchFile loadSyntheticCorpus loadSyntheticEmbeddings submitFeedback reportError
  trackEvent listCommunityChats listCommunityDebates submitToCommunity copyFromCommunity loadCommunityDebateSession loadCommunityDebateDiagnostics
  loadPendingDebateDiagnostics loadCommunityOpEd loadCommunityChatSession communitySubmit submitAskToCommunity createSupportCase listSupportCases
  getSupportCaseDetail uploadCaseAttachment downloadCaseAttachment listAdminSupportCases respondToSupportCase updateSupportCaseStatus listOrganizations
  getOrganization getOrganizationsByPov getOrganizationsByTopic getOrganizationsByPolicy getOrganizationEdges getEntity listEntities
  getContainerMentions getCalibrationHistory getCalibrationLog openDiagnosticsWindow openPovProgressionWindow closeDiagnosticsWindow
  sendDiagnosticsState focusDiagnosticsWindow setZoomFactor onZoomCommand openDiffWindow openPromptDiffWindow openDebateWindow closeDebateWindow
  getCliFileArg terminalSpawn terminalWrite terminalResize terminalKill fetchUrlContent pickDocumentFile pickDocumentFromFile
  documentExtractionAvailable clipboardWriteText growWindow shrinkWindow isMaximized openExternal syncCommit dumpFlightRecorder openFile
  openFlightRecorderViewer onDiagnosticsStateUpdate onDiagnosticsPopoutClosed openChatWindow onChatPopoutClosed onChatWindowLoad onReExtractClaims
  onDebateWindowLoad onDebatePopoutClosed onGenerateTextProgress onReloadTaxonomy onOpenPastEditReview onFocusNode onTaxonomyUpdated
  focusNodeInMainWindow onTerminalData onTerminalExit onBriefTimeout onBriefRetriesExhausted captureScreenshot getFlags getErrorSummary listErrors
  getErrorDetail getUsageRegistry getWebAppUrl adminReviewConfigured adminReviewQueue adminReviewStats adminReviewDetail adminReviewAction
  adminRemoveCommunityItem renameCommunityItem
`.trim().split(/\s+/);

describe('AppAPI methods and the draft confinement (t/3823)', () => {
  const body = types.slice(types.indexOf('export interface AppAPI'));
  const methods = [...body.slice(0, body.search(/^\}/m)).matchAll(/^ {2}(\w+)\??[:(]/gm)].map(m => m[1]);

  it('decides about every method', () => {
    const decided = new Set<string>([...KEPT_TO_COMPANY, ...ALWAYS_OFF, 'nliClassify', ...Object.keys(SAFE_WITH_REASON), ...NO_AI]);
    expect(methods.length).toBeGreaterThan(200);
    expect(methods.filter(name => !decided.has(name)), 'confine these in draftConfinement.ts, or list them here with why they are safe').toEqual([]);
  });
});
