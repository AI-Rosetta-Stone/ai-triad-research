import { useState, useEffect } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { bridgeGet } from '../bridge/web-bridge';
import { bindToolMemoryOwner } from '../navigation/toolMemory';
import { setViewerAnonymous } from '../lib/pollGate';

export interface AuthInfo { user: string; anonymous: boolean; idp: string }

export interface QuotaLimits {
  maxChats: number;
  maxDebates: number;
}

export interface UserProfile {
  userId: string;
  displayName: string;
  idp: string | null;
  isAnonymous: boolean;
  isAdmin: boolean;
  quotas: QuotaLimits | null;
  geminiAllowlisted: boolean;
}

export function useAuthStatus(): AuthInfo | null {
  const [auth, setAuth] = useState<AuthInfo | null>(null);
  useEffect(() => {
    if (import.meta.env.VITE_TARGET !== 'web') return;
    // t/1936: the tool memory belongs to one user: a different one (sign-out, a user switch) starts it empty.
    bridgeGet<AuthInfo>('/api/auth/me').then((info) => { setViewerAnonymous(info?.anonymous === true); if (info) bindToolMemoryOwner('user', info.anonymous ? 'anonymous' : info.user); setAuth(info); }).catch((err) => {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'useAuthStatus', level: 'warn', message: 'Auth status check failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    });
  }, []);
  return auth;
}

export function useUserProfile(): UserProfile | null {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  useEffect(() => {
    if (import.meta.env.VITE_TARGET !== 'web') return;
    bridgeGet<Omit<UserProfile, 'geminiAllowlisted'> & { geminiAllowlisted?: boolean }>('/api/user/profile')
      .then((data) => setProfile({ ...data, geminiAllowlisted: data.geminiAllowlisted ?? false }))
      .catch((err) => {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'useAuthStatus', level: 'warn', message: 'User profile fetch failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      });
  }, []);
  return profile;
}
