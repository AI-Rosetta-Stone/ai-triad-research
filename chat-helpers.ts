// Helper functions for chat.ts refactoring

/** Helper to build the URL content block string */
export function buildUrlContentBlock(result: any): string {
  return `\n\nContent of ${result.finalUrl} fetched at ${new Date().toISOString()}:\n${result.text}`;
}

/** Helper to log URL fetch results to flight recorder */
export function logUrlFetchResults(requested: number, urlMeta: any[]): void {
  const fetched = urlMeta.filter(e => e.urlRetrievalStatus === 'SUCCESS').length;
  if (urlMeta.length) {
    getGlobalRecorder()?.record({
      type: 'ai.request', component: 'ai-chat-stream', level: 'info',
      message: 'chat-stream url fetch-and-inject',
      data: { requested, fetched, failed: urlMeta.length - fetched },
    });
  }
}

// Guard functions for enforceChatAccess
export function deniedDueToBackendNotAllowed(res: any, tier: any, backend: string): boolean {
  if (!proxyTiers.isBackendAllowed(tier, backend)) {
    writeJsonError(res, 403, `Backend '${backend}' not available on your tier`, { tier_level: tier.level });
    return true;
  }
  return false;
}

export function deniedDueToRateLimit(res: any, tier: any, isFree: boolean, limitKey: string): boolean {
  const rpmCheck = isFree
    ? rateLimiter.checkRate(limitKey, tier.limits.requestsPerMinute, 60_000)
    : rateLimiter.checkRequestRate(limitKey, tier.limits.requestsPerMinute);
  
  if (!rpmCheck.allowed) {
    writeJsonError(res, 429, 'Rate limit exceeded', { limitType: 'requests_per_minute', retryAfterMs: rpmCheck.retryAfterMs });
    return true;
  }
  return false;
}

export function deniedDueToTokenLimit(res: any, tier: any, limitKey: string): boolean {
  const tokenCheck = rateLimiter.checkTokenLimit(limitKey, tier.limits.tokensPerDay);
  if (!tokenCheck.allowed) {
    writeJsonError(res, 429, 'Daily token limit exceeded', { limitType: 'tokens_per_day' });
    return true;
  }
  return false;
}

/** Write a JSON error response */
export function writeJsonError(res: any, status: number, message: string, data: Record<string, unknown>): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: message, ...data }));
}
