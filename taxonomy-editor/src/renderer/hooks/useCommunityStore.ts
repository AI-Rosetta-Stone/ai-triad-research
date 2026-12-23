// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { SubmitOptions, SubmitResult } from '../bridge/submitTypes';
import { create } from 'zustand';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { bridgeGet, bridgePost } from '../bridge/web-bridge';
import { useTaxonomyStore } from './useTaxonomyStore';
import { mapErrorToUserMessage } from '../utils/errorMessages';
import type { OpEdCommunityEntry } from '../../../../lib/oped/types';
import type { SpeakerId } from '../../../../lib/debate/types';
import type { TitleProvenance } from '@lib/debate/debateTitle';
import type { DebateCamp } from '../../../../lib/debate/debateCamps';
import { isTopicRouteUnavailable } from '../bridge/topicRouteRefusal';

export interface CommunityItem {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  community_metadata?: {
    submitted_by_display: string;
    submitted_at: string;
    approved_at: string;
    original_id: string;
  };
}

export interface CommunityChat extends CommunityItem {
  mode?: string;
  model?: string;
  pover?: Exclude<SpeakerId, 'user'>;
  /** t/2534 (t/2491): the AI-drafted list title; `title` stays the full topic. */
  short_title?: string;
  title_provenance?: TitleProvenance;
  title_model?: string;
}

export interface CommunityDebate extends CommunityItem {
  phase?: string;
  // Populated by the community list payload once the server-side surfacing lands
  // (t/2368, ServerAPI); optional so the type is valid before/after that. Lets
  // DebateTable read cd.model / cd.turn_count directly instead of duck-typing (t/2362).
  model?: string;
  turn_count?: number;
  /** t/1306: the camps that spoke, fixed order acc, saf, skp (the community listing projection). Absent = unknown: no tags. */
  camps?: DebateCamp[];
}

/** t/3622 — community inquiry entry. Mirrors OpEdCommunityEntry's shape (question ~ topic,
 *  verdict_count ~ voice_count); server projection lives in community.ts's listCommunityInquiries. */
export interface CommunityInquiry {
  id: string;
  question: string;
  created_at: string;
  updated_at: string;
  camps: string[];
  verdict_count: number;
  community_metadata?: CommunityItem['community_metadata'];
  /** User-assigned display name (t/4891), same field admin rename writes (t/4898). Absent:
   *  display the question, same fallback as `cardTitle`/`inquiryDisplayTitle`. */
  title?: string;
}

export interface Submission {
  id: string;
  type: 'chat' | 'debate' | 'oped' | 'inquiry';
  originalId: string;
  submittedBy: string;
  submittedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  note?: string;
  /** t/3052: the submitter ticked the box, so approving publishes the AI prompts and replies too. */
  publishDiagnosticsAck?: true;
  /** The submitted item, as sent. Its `diagnostics` are raw: read only the debate itself from it (t/3065). */
  data?: unknown;
}

interface CommunityStore {
  chats: CommunityChat[];
  debates: CommunityDebate[];
  opeds: OpEdCommunityEntry[];
  inquiries: CommunityInquiry[];
  submissions: Submission[];
  loading: boolean;
  error: string | null;

  fetchChats: () => Promise<void>;
  fetchDebates: () => Promise<void>;
  fetchOpeds: () => Promise<void>;
  fetchInquiries: () => Promise<void>;
  fetchSubmissions: (status?: string) => Promise<void>;
  submitItem: (type: 'chat' | 'debate' | 'oped' | 'inquiry', data: unknown, note?: string, options?: SubmitOptions) => Promise<SubmitResult>;
  copyItem: (type: 'chats' | 'debates' | 'opeds' | 'inquiries', communityId: string) => Promise<string>;
  removeItem: (type: 'chats' | 'debates' | 'opeds' | 'inquiries', id: string, reason?: string) => Promise<void>;
  /** Admin rename (t/4898) — distinct from My-row rename (`InquiryTab`'s `onRename` etc.), which
   *  renames the reader's OWN item and never touches this store. */
  renameItem: (type: 'chats' | 'debates' | 'opeds' | 'inquiries', id: string, title: string, reason?: string) => Promise<void>;
  approveSubmission: (id: string) => Promise<void>;
  rejectSubmission: (id: string) => Promise<void>;
}

function isElectronMode(): boolean {
  return typeof window !== 'undefined' && 'electronAPI' in window;
}

function getCommunityBaseUrl(): string {
  if (!isElectronMode()) return '';
  const url = useTaxonomyStore.getState().communityServerUrl;
  return url.replace(/\/+$/, '');
}

export const useCommunityStore = create<CommunityStore>((set) => ({
  chats: [],
  debates: [],
  opeds: [],
  inquiries: [],
  submissions: [],
  loading: false,
  error: null,

  fetchChats: async () => {
    if (isElectronMode()) { set({ chats: [], loading: false }); return; }
    set({ loading: true, error: null });
    try {
      const chats = await bridgeGet<CommunityChat[]>('/api/community/chats');
      set({ chats, loading: false });
      api.trackEvent('community_browse', 'community', { type: 'chats', count: chats.length });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'community-store', level: 'error', message: 'Failed to fetch community chats', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ error: mapErrorToUserMessage(err), loading: false });
    }
  },

  fetchDebates: async () => {
    if (isElectronMode()) { set({ debates: [], loading: false }); return; }
    set({ loading: true, error: null });
    try {
      const debates = await bridgeGet<CommunityDebate[]>('/api/community/debates');
      set({ debates, loading: false });
      api.trackEvent('community_browse', 'community', { type: 'debates', count: debates.length });
    } catch (err) {
      const refused = isTopicRouteUnavailable(err); // t/2587: a topic that does not offer community debates shows none, not an error
      getGlobalRecorder()?.record({ type: 'system.error', component: 'community-store', level: refused ? 'warn' : 'error', message: 'Failed to fetch community debates', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set(refused ? { debates: [], loading: false } : { error: mapErrorToUserMessage(err), loading: false });
    }
  },

  fetchOpeds: async () => {
    if (isElectronMode()) { set({ opeds: [], loading: false }); return; }
    set({ loading: true, error: null });
    try {
      const opeds = await bridgeGet<OpEdCommunityEntry[]>('/api/community/opeds');
      const missing = opeds.filter(e => !e.topic);
      if (missing.length > 0) {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'community-store', level: 'warn', message: `community opeds missing topic on ${missing.length} entr${missing.length === 1 ? 'y' : 'ies'}: ${missing.map(e => e.id).join(', ')}` });
      }
      set({ opeds, loading: false });
      api.trackEvent('community_browse', 'community', { type: 'opeds', count: opeds.length });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'community-store', level: 'error', message: 'Failed to fetch community op-eds', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ error: mapErrorToUserMessage(err), loading: false });
    }
  },

  fetchInquiries: async () => {
    if (isElectronMode()) { set({ inquiries: [], loading: false }); return; }
    set({ loading: true, error: null });
    try {
      const inquiries = await bridgeGet<CommunityInquiry[]>('/api/community/inquiries');
      set({ inquiries, loading: false });
      api.trackEvent('community_browse', 'community', { type: 'inquiries', count: inquiries.length });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'community-store', level: 'error', message: 'Failed to fetch community inquiries', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ error: mapErrorToUserMessage(err), loading: false });
    }
  },

  fetchSubmissions: async (status?: string) => {
    if (isElectronMode()) { set({ submissions: [], loading: false }); return; }
    set({ loading: true, error: null });
    try {
      const qs = status ? `?status=${status}` : '';
      const submissions = await bridgeGet<Submission[]>(`/api/admin/submissions${qs}`);
      set({ submissions, loading: false });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'community-store', level: 'error', message: 'Failed to fetch submissions', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ error: mapErrorToUserMessage(err), loading: false });
    }
  },

  submitItem: async (type, data, note, options) => {
    const base = getCommunityBaseUrl();
    if (isElectronMode()) {
      // Electron renderer fetch to the remote server is blocked by browser CORS
      // (the renderer origin is never in the server's allowlist). Route through the
      // main process (net.fetch), which is not subject to CORS.
      if (!base) {
        throw new Error('Community server URL not configured. Set it in Settings to share debates.');
      }
      return api.communitySubmit(base, { type, data, note, ...options });
    }
    return bridgePost<SubmitResult>(`${base}/api/community/submit`, { type, data, note, ...options });
  },

  copyItem: async (type, communityId) => {
    if (isElectronMode()) throw new Error('Community Library is not available in desktop mode');
    const result = await bridgePost<{ newId: string }>('/api/community/copy', { type, communityId });
    api.trackEvent('community_copy', 'community', { type, communityId });
    return result.newId;
  },

  removeItem: async (type, id, reason) => {
    const listKey = type;
    const prev = useCommunityStore.getState()[listKey];
    set({ [listKey]: prev.filter(item => item.id !== id) });
    try {
      // t/4898 (Quality, t/4898#3/p/356#166): api.adminRemoveCommunityItem already dispatches
      // to the right transport per platform (IPC on Electron, `del()` through web-bridge on
      // web) — the isElectronMode()/bare-fetch branch this used to need was working around
      // `del()` having no body support, not a real platform difference.
      await api.adminRemoveCommunityItem(type, id, reason);
      api.trackEvent('community_admin_remove', 'community', { type, id });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'community-store', level: 'error', message: 'Failed to remove community item', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ [listKey]: prev });
      throw err;
    }
  },

  renameItem: async (type, id, title, reason) => {
    const listKey = type;
    const prev = useCommunityStore.getState()[listKey];
    // t/4898: mirrors the server's own per-type field mapping (communityReviewIO.ts /
    // community.ts, t/4895/t/4894) — opeds store their display name as `topic`, every other
    // type as `title`.
    const field = type === 'opeds' ? 'topic' : 'title';
    set({ [listKey]: prev.map(item => (item.id === id ? { ...item, [field]: title } : item)) });
    try {
      await api.renameCommunityItem(type, id, title, reason);
      api.trackEvent('community_admin_rename', 'community', { type, id });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'community-store', level: 'error', message: 'Failed to rename community item', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ [listKey]: prev });
      throw err;
    }
  },

  approveSubmission: async (id) => {
    if (isElectronMode()) return;
    await bridgePost(`/api/admin/submissions/${id}/approve`, {});
  },

  rejectSubmission: async (id) => {
    if (isElectronMode()) return;
    await bridgePost(`/api/admin/submissions/${id}/reject`, {});
  },
}));
