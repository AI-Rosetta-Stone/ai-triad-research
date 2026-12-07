// t/1491 (t/1487): the two runtime-config values Home reads from GET /api/config/client: `home: { synthesisDebateId, featuredDebateIds }`.
// '' or [] hides the section. A server that predates the keys sends nothing: both sections hide (no error).
import { useEffect, useState } from 'react';
import { getClientConfig, onClientConfigRefresh } from '../../lib/clientConfig';

export interface HomeConfig { synthesisDebateId: string; featuredDebateIds: string[] }

export function readHomeConfig(): HomeConfig {
  const home = getClientConfig().home;
  return {
    synthesisDebateId: typeof home?.synthesisDebateId === 'string' ? home.synthesisDebateId : '',
    featuredDebateIds: Array.isArray(home?.featuredDebateIds) ? home.featuredDebateIds.filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 50) : [],
  };
}

export function useHomeConfig(): HomeConfig {
  const [cfg, setCfg] = useState(readHomeConfig);
  useEffect(() => onClientConfigRefresh(() => setCfg(readHomeConfig())), []);
  return cfg;
}
