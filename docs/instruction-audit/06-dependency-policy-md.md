# Instruction audit, group 6: `docs/security/dependency-policy.md` (t/2234, Phase 1)

Author: AI Rosetta Stone. Proposal only: nothing is applied. Owner of the file: AI Rosetta Stone (`resolve-owner`); the policy itself (licences, the SLA, who may dismiss an alert) belongs to the Tech Lead and Security, so every row below that touches a policy rather than a fact is flagged for them and has no diff. 179 lines, 1,995 words. Target models: all roles that touch dependencies (root `AGENTS.md` points here for security bumps). The diff at the end changes the header and one cross-reference (2 lines in, 3 out) and passes `git apply --check`.

## Findings

| # | Where | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|---|
| D1 | Header | "**Last reviewed:** 2026-08-03 / **Owner:** Technical Lead" | stale fact | A "last reviewed" date four months old reads as authoritative and says nothing a reader can act on (git history has the dates); the owner line omits `resolve-owner`'s answer. Proposed: drop the date line, name both owners. | medium |
| D2 | Executing a bump, dismissal paragraph | "route the dismissal to **Main TL** (security-surface gate, see Dismissal Rules above)" | contradiction | "Main TL" is an Orca-era name (the role is Tech Lead), and "Dismissal Rules" is BELOW this paragraph (line 128 against 92), not above. | high |
| D3 | Dismissal Rules 6 | "the Technical Lead role holds code-scanning write (`Bash(gh api -X PATCH .../code-scanning/alerts/*)`, role-scoped, granted 2026-08-03). No other role inherits it." | stale fact (likely) | The permission syntax is a Claude Code allow-rule from the Orca setup; under Interweave, permissions are not configured through Interweave (claude app manual), so who may PATCH alerts is set elsewhere. Which is true now is a Security fact. No diff. **Security** confirms who holds it and how. | medium |
| D4 | Current Exceptions | "1 UNLICENSED package / None / Needs investigation" | stale fact (likely) | Dated 2026-08, still "needs investigation" four months on. Either resolved (then say so) or open (then it needs a ticket). No diff. **Security**. | low |
| D5 | Editing `.github/dependabot.yml` | "Use `no-auto-enqueue` until the window opens." and "#5023 cost 105 and #5034 cost 72 (t/313#23, t/317#4)" | incomplete, history | The pilot's unexplained-hold reminder (t/2268) will flag a `no-auto-enqueue` label without a `Held:` line in the body: add "with a `Held: <reason, ticket>` line" once t/2268 is live. The two PR numbers are incident detail for a rule that stands without them. No diff yet. | medium |
| D6 | Audit Schedule | "Per-release \| Regenerate SBOM, verify currency \| Taxonomy Editor agent" | stale fact | No collaborator is named "Taxonomy Editor agent"; the release owner today is not stated anywhere I could find. No diff. **TL** names it. | medium |
| D7 | Vulnerability Response, Process | "`npm audit` + `pip-audit`", "(npm, pip, GitHub Actions)" | possibly stale | The repo resolves dependencies with pnpm (the bump section says so); whether the weekly audit runs `pnpm audit` is a Security fact. No diff. | low |
| D8 | Code scanning triage | "As of 2026-08-03 the queue held 1,066 Trivy alerts covering 263 unique CVEs - a ~4x multiplier." | dated example | The rule ("count by unique CVE ID") stands; the snapshot is four months old. Keep it as an example only if re-dated. No diff. | low |

## Kept as written

The licence tables, the SLA table and its "clock runs on business days", the override mechanics (an exact script for a fragile operation: one atomic PR, the colon-space rule, "verified on origin/main"), the accept-with-rationale path, the new-dependency checklist, the dismissal rules 1 to 5, the SBOM section. The policy's rules are not loosened anywhere in this report.

## Proposed diff

```diff
diff --git a/docs/security/dependency-policy.md b/docs/security/dependency-policy.md
index 0c8f94951..0eb9aedbd 100644
--- a/docs/security/dependency-policy.md
+++ b/docs/security/dependency-policy.md
@@ -3,4 +3,3 @@
 **Status:** Active
-**Last reviewed:** 2026-08-03
-**Owner:** Technical Lead
+**Owner:** AI Rosetta Stone (the document, `resolve-owner`); the Technical Lead owns the policy
 
@@ -91,3 +90,3 @@ Hard-won from t/3440, t/3442, and t/3443. For a **transitive** npm dependency (t
 
-**No patched version exists?** Then accept-with-rationale. Trace `pnpm why <pkg>`; if the vulnerable code path is unreachable (build-time-only, extracts our own artifacts, zero first-party/runtime use), route the dismissal to **Main TL** (security-surface gate, see Dismissal Rules above), then dismiss as `not_used` with explicit **re-open triggers** (a patched version ships, so bump instead; or the package gains a first-party or runtime consumer, so re-triage). Mind the 280-char `dismissed_comment` cap; the full chain, grep, and threat-model go on the ticket (t/2547 / t/2866 / t/3442).
+**No patched version exists?** Then accept-with-rationale. Trace `pnpm why <pkg>`; if the vulnerable code path is unreachable (build-time-only, extracts our own artifacts, zero first-party/runtime use), route the dismissal to the **Tech Lead** (security-surface gate, see Dismissal Rules below), then dismiss as `not_used` with explicit **re-open triggers** (a patched version ships, so bump instead; or the package gains a first-party or runtime consumer, so re-triage). Mind the 280-char `dismissed_comment` cap; the full chain, grep, and threat-model go on the ticket (t/2547 / t/2866 / t/3442).
 
```
