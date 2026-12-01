// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/509 (t/504): the poll-lease config server.ts hands GitHubAPIBackend. The backend arms the lease only when
// maxReplicas > 1, so at one replica (prod and staging today, main.bicep MAX_REPLICAS '1') nothing changes.
// Omitted when no storage account is configured (local and Electron runs).
// t/856 (TL p/50#217): the container is per environment, read from POLL_COORDINATION_CONTAINER (staging sets a
// staging- name). Unset or blank leaves it to the backend's default ('poll-coordination') with a boot WARN.

import { log } from './logger.js';

export interface PollLeaseConfig {
  accountUrl: string;
  maxReplicas: number;
  container?: string;
}

export function pollLeaseConfigFromEnv(env: NodeJS.ProcessEnv, maxReplicas: number): PollLeaseConfig | undefined {
  const accountUrl = env.AZURE_STORAGE_ACCOUNT_URL?.trim();
  if (!accountUrl) return undefined;
  const container = env.POLL_COORDINATION_CONTAINER?.trim();
  if (!container) {
    log.server.warn({ component: 'poll-lease' },
      'POLL_COORDINATION_CONTAINER not set — the GitHub poll lease uses the backend default container (set it per app in Bicep, t/856)');
    return { accountUrl, maxReplicas };
  }
  return { accountUrl, maxReplicas, container };
}
