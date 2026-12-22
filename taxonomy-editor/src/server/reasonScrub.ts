// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2163 D3 (Security, p/93#463): what an admin or operator reads about WHY a topic is not ready is a reason CODE and a short FIXED sentence,
// never raw error text. Raw text (git, mint, blob and file-system errors can hold a credentialed URL, a token or a path) goes only to the server
// log and the recorder, and even there it is scrubbed where it is BUILT, in this one module, so every surface that shows a reason (the admin
// health view, the log line, ServerStorage's validator in t/2300) uses the same code list and the same scrub.

export const REASON_CODES = [
  'credentials_missing', 'mint_failed', 'clone_failed', 'auth_refused', 'manifest_invalid', 'store_unreachable', 'timeout', 'unknown',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export const REASON_MESSAGES: Readonly<Record<ReasonCode, string>> = Object.freeze({
  credentials_missing: 'The credentials for this topic are not set.',
  mint_failed: 'A credential for this topic could not be obtained.',
  clone_failed: 'This topic\'s data could not be fetched from its repository.',
  auth_refused: 'This topic\'s data store refused the request.',
  manifest_invalid: 'This topic\'s manifest or data is missing or invalid.',
  store_unreachable: 'This topic\'s data store could not be read.',
  timeout: 'Validating this topic timed out.',
  unknown: 'This topic could not be validated; see the server log.',
});

const KNOWN = new Set<string>(REASON_CODES);

/** Codes other modules throw for a topic's backend, mapped to ours (t/2730): a repo topic with no credential, and a topic backend that could not be built. */
const CODE_ALIASES: Readonly<Record<string, ReasonCode>> = Object.freeze({ topic_credentials_missing: 'credentials_missing', topic_backend_unavailable: 'store_unreachable' });

/** A code the error carries itself (an ActionableError code, or a node errno), when it is one of ours. */
function ownCode(err: unknown): ReasonCode | null {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return null;
  if (KNOWN.has(code)) return code as ReasonCode;
  return Object.hasOwn(CODE_ALIASES, code) ? CODE_ALIASES[code] ?? null : null; // own keys only: a code such as `constructor` or `__proto__` is not an alias
}

const KEYWORDS: readonly [RegExp, ReasonCode][] = [
  [/credential|token (is )?(missing|not set)|not configured/i, 'credentials_missing'],
  [/\bmint/i, 'mint_failed'],
  [/\bclone\b|\bfetch(ing)? failed/i, 'clone_failed'],
  [/\b40[13]\b|unauthori[sz]ed|forbidden|refused|\bauth(?:entication|orization)?\b/i, 'auth_refused'],
  [/manifest|topic\.json|invalid|empty|no taxonomy|not a topic/i, 'manifest_invalid'],
  [/timed? ?out|timeout|ETIMEDOUT/i, 'timeout'],
  [/ENOENT|ECONN|EACCES|unreachable|not readable|unreadable|ENOTFOUND/i, 'store_unreachable'],
];

/** Map an error (or the text of one) to one code from the closed list. Never returns the text. */
export function classifyReason(errOrText: unknown): ReasonCode {
  const own = ownCode(errOrText);
  if (own) return own;
  const text = errOrText instanceof Error ? errOrText.message : typeof errOrText === 'string' ? errOrText : '';
  for (const [re, code] of KEYWORDS) if (re.test(text)) return code;
  return 'unknown';
}

export const SCRUBBED_MAX_CHARS = 300;
/** The raw text is cut to its first line and this many characters BEFORE any pattern runs (Security p/93#477). */
export const SCRUB_INPUT_MAX_CHARS = 4096;

const RULES: readonly [RegExp, string][] = [
  // Azure (t/2300 uses this module): a whole storage connection string, then NAMED secrets wherever they appear (a SAS query part, a key in a settings line).
  [/\bDefaultEndpointsProtocol=[^\s'"`]*/gi, '<connection-string>'],
  [/\b(AccountKey|SharedAccessKey|SharedAccessSignature|sig|sas|Password|pwd|Secret|ApiKey|client_secret)=[^;&\s'"`]*/gi, '$1=<redacted>'],
  // A private key block, to its end or the end of the text.
  [/-----BEGIN [A-Z ]+-----[\s\S]*?(-----END [A-Z ]+-----|$)/g, '<key>'],
  // URL userinfo and query string: https://u:tok@host/x?y -> https://host/x
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, '$1'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#]*)\?[^\s]*/gi, '$1'],
  // Token shapes and credential headers.
  [/\b(ghs|ghp|gho|ghu|ghr)_[A-Za-z0-9_]{6,}/g, '<token>'],
  [/\bgithub_pat_[A-Za-z0-9_]{6,}/g, '<token>'],
  [/\bBearer\s+[^\s,;]+/gi, 'Bearer <token>'],
  [/\bAuthorization:\s*[^\r\n]*/gi, 'Authorization: <redacted>'],
  // Any 40 or more character base64 or hex run.
  [/[A-Za-z0-9+/_=-]{40,}/g, '<token>'],
  // Absolute paths: Windows drive and UNC, and the usual POSIX roots.
  [/(?<![A-Za-z0-9])[A-Za-z]:[\\/](?![\\/])[^\s'"`,;)]*/g, '<path>'],
  [/\\\\[^\s\\]+\\[^\s'"`,;)]*/g, '<path>'],
  [/(^|[\s'"`(=:])\/(home|Users|root|data|state|var|tmp|mnt|opt|etc|srv|app|usr)\b[^\s'"`,;)]*/g, '$1<path>'],
];

/**
 * Free text kept for the server log: the first line only (no stack lines), URL userinfo and query strings removed, token shapes and credential
 * headers redacted, any 40+ character run redacted, absolute paths replaced with `<path>`, control characters removed, cut to 300 characters.
 * Never put a request-supplied value in the text that goes through here.
 */
export function scrubReason(raw: string): string {
  let text = raw.slice(0, SCRUB_INPUT_MAX_CHARS).split(/\r?\n/, 1)[0] ?? ''; // cut BEFORE any pattern runs: a huge or hostile message never reaches the regexes
  for (const [re, to] of RULES) text = text.replace(re, to);
  const flat = Array.from(text).filter(ch => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127).join('').trim();
  return flat.length > SCRUBBED_MAX_CHARS ? flat.slice(0, SCRUBBED_MAX_CHARS - 1) + '…' : flat;
}
