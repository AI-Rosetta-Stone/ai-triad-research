# Instruction audit, group 11: the ten remaining team-level skills (t/2234, Phase 1)

Author: AI Rosetta Stone. Proposal only: nothing is applied. Group 10 covered the seven most-used team-level skills. This group covers the other ten in `.interweave/skills`: `add-ai-backend`, `add-test`, `trivial-change`, `skill-drift-check`, `smoke-ui`, `add-rest-endpoint`, `add-bridge-method`, `add-ps-cmdlet`, `add-fault-test` and `triage-flight-recorder`. Method as group 10: a skill changes at its source (`.orca/skills/<name>/SKILL.md`), is committed to the overlay with `ogit add -f`, and is published with `node .interweave/tools/sync-skills.mjs` (t/1098). The role-level skills (the `tl-*` set and the others in each role folder) are group 12.

Depth, honestly: I read `add-ai-backend`, `add-test`, `trivial-change`, `skill-drift-check` and the head of `smoke-ui` in full. For `add-rest-endpoint`, `add-bridge-method`, `add-ps-cmdlet`, `add-fault-test` and `triage-flight-recorder` I checked every file path they name against `origin/main` (all exist), counted stale-term hits (`Main-TL`, `poviewer`, `workflow-app`, `electron-mcp`, bare full-suite Pester) and read the lines that hit; I did not read their bodies line by line. Findings below are limited to what I checked.

## Findings

| # | Skill | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|---|
| G1 | `smoke-ui` | The whole skill: "Smoke-test ... via electron-mcp", "The `electron-mcp` MCP server must be connected", `mcp__electron-mcp__list_sessions` (33 mentions) | rejected tool | The Tech Lead rejected electron-mcp because it attaches to any running Electron app (t/644#3); the replacement is `/electron-capture`, which launches only its own instance. A fresh session has no `electron-mcp` server, so step 1 cannot run. | high |
| G2 | `smoke-ui` | Two front-matter blocks (`---` ... `---` twice at the top, with two different `description` lines) | corrupted file | The published copy has duplicated front matter (4 `---` lines in the first 12). The second block is body text to the loader, and the two descriptions disagree. | high |
| G3 | `add-test` | "Tag must be one of the registered tags (see Pester Tag Registry in root AGENTS.md): `health`, `ingestion`, ..." | wrong pointer, copied list | The registry is in `docs/dev-commands-and-testing.md` ("### Pester Tag Registry", with per-tag suite counts), not in the root file; the nine tags are copied here and will drift. Point to the doc. | high |
| G4 | `add-test` | `Invoke-Pester ./tests/                   # full suite` and the checklist's "`Invoke-Pester ./tests/` (PS)" | rule conflict | Full suites run through `node operations/devops/heavy-lock.mjs run -- <command>` (root AGENTS.md, Heavy runs). Same finding as `review-ps` S1 in group 10. | high |
| G5 | `add-ps-cmdlet` | "(see Search Tooling Rule in root AGENTS.md)" | dead pointer | Root AGENTS.md has no such section now (it survives only in `docs/LessonsLearned.md`). State the rule in a clause: use `Select-String`, not `rg` or `grep`, in scripts. | high |
| G6 | `trivial-change` | "when in doubt, route to Quality (Technical Lead)" | wrong name | Quality and the Tech Lead are two roles. A self-cert that is doubtful goes to the Tech Lead (design) or Quality (tests); the parenthesis merges them. | high |
| G7 | `trivial-change` | "Landing requires an operation that can affect shared `main` ... (see the direct-mode rules in root AGENTS.md)" and "(t/3714 entry 13 / #2521)" | dead pointer, history | Root AGENTS.md has no direct-mode rules; the shared-checkout rules are in "Shared Checkout and Git Hygiene" and `docs/pr-landing.md`. Also the `Verify gate` line says `Invoke-Pester ./tests/` (G4). | medium |
| G8 | `add-ai-backend` | "Escalate to Main-TL", "Main-TL review", "Deviations: ... Main-TL review" (3 times) | stale name | "Main-TL" is the Orca name; it is the Tech Lead. Same finding as `R-C` in group 9. | high |
| G9 | `add-ai-backend` | "Coupling reference: `reference_ai_backend_coupling_sites`" and the tail of history (`t/1932`, `t/1938`, `t/2583`, `t/3276`, `t/3280`, `t/3555`, `PR #216`) | history, an unresolvable reference | The reference is a memory-file name an agent cannot open; the incident numbers are Orca-era. Keep the coupling map (it is accurate: every file path in it resolves on `origin/main`, and `verify:config` still has the gates it names). Cut the tail to one line. About 120 words. | medium |
| G10 | `skill-drift-check` | "`feedback-rule-drift-check` still calls Orca's `list_feedback_rules` ... needs the same rewrite (see t/1098)" | stale fact | The feedback-rule system is gone under Interweave (root AGENTS.md, TL ruling t/1098#3), and no `feedback-rule-drift-check` skill is published. The sentence points at a thing that no longer exists; delete it and the "Self-cert" line that names it. | high |
| G11 | `skill-drift-check` | "create one with the `tickets` app ... assigned to AI Rosetta Stone" and "Ping with `chat send`" | fine, noted | Correct for this repo. The skill has a single owner who is also its reminder's target; no change. | |
| G12 | `add-rest-endpoint`, `add-bridge-method`, `add-ps-cmdlet`, `add-fault-test`, `triage-flight-recorder` | (paths) | checked | Every file path each names exists on `origin/main`; none mentions `poviewer`, `workflow-app` or `Main-TL`. `add-ps-cmdlet`'s only stale text is G5. | high (for what I checked) |

## Proposed diffs

`smoke-ui` (owner: me, as the skill's author; it needs a rewrite, not a patch). I propose retiring it and pointing to `electron-capture` rather than rewriting 1,000 words for a tool nobody can connect; if the Tech Lead wants the smoke checks kept, they become a scenario for the `electron-capture` harness (the README says how to write one), which is a ticket, not a skill edit.

```diff
--- a/.orca/skills/smoke-ui/SKILL.md
+++ b/.orca/skills/smoke-ui/SKILL.md
(delete the skill; its three checks (Summaries tab, Intellectual Lineage panel, Debate Popout) become a capture scenario if wanted)
```

`add-test`:

```diff
-Tag must be one of the registered tags (see Pester Tag Registry in root AGENTS.md): `health`, `ingestion`, `taxonomy`, `template`, `debate`, `enrichment`, `Build`, `config`, `powershell`. Add a new tag only with TL approval.
+Tag must be one of the registered tags (see "Pester Tag Registry" in `docs/dev-commands-and-testing.md`). Add a new tag only with TL approval.
-Invoke-Pester ./tests/                   # full suite
+# the full suite is a heavy run: node operations/devops/heavy-lock.mjs run -- pwsh -c "Invoke-Pester ./tests/"
```

`add-ps-cmdlet`:

```diff
-- **No `rg`/`grep` in scripts** — use `Select-String` (see Search Tooling Rule in root AGENTS.md)
+- **No `rg`/`grep` in scripts**: use `Select-String`
```

`trivial-change`:

```diff
-- You're uncertain whether a criterion is met — when in doubt, route to Quality (Technical Lead)
+- You're uncertain whether a criterion is met: when in doubt, ask the Tech Lead
-(see the direct-mode rules in root AGENTS.md)
+(see "Shared Checkout and Git Hygiene" in root AGENTS.md and `docs/pr-landing.md`)
```

`add-ai-backend` (owner: me, the registry owner):

```diff
-**Escalate to Main-TL** only if the provider is NOT OpenAI-compatible
+**Escalate to the Tech Lead** only if the provider is NOT OpenAI-compatible
-- Provider not OpenAI-compatible → Main-TL review (novel dispatch/parse shape).
+- Provider not OpenAI-compatible → Tech Lead review (novel dispatch/parse shape).
(and the same for the third mention in section 5; delete the final italic history paragraph and its `reference_ai_backend_coupling_sites` pointer)
```

`skill-drift-check`:

```diff
-### Not covered any more
-
-The registry description-drift scan ... `feedback-rule-drift-check` still calls Orca's `list_feedback_rules`, which Interweave sessions do not have; that skill needs the same rewrite (see t/1098).
-
-### Self-cert
-
-Non-gate observability/alert, same class as `feedback-rule-drift-check` (t/3699#1 ruling) and this check's originating tickets (t/4765, t/4837): routine, no TL design review.
+### Not covered any more
+
+The registry description-drift scan: there is no registry, and the published copy is the file, so its frontmatter cannot differ from itself.
+
+### Self-cert
+
+Non-gate observability and alert: routine, no TL design review.
```

## What this group shows about the three layers (plan question 1)

The same three defects recur across skills as across the rule documents: a **dead pointer** to a section the root file no longer has (G5, G7), a **copied list** that drifts (G3, and the nine tags), and **Orca-era names** (G8, G6). The fix is the group 9 rule: one home per rule, and a skill points to it by document and heading. A skill that names a doc heading can be checked mechanically; `skill-drift-check` could grow one more step that resolves every `see ... in <doc>` pointer, which would have caught G3 and G5 (a proposal, not built).

## What I did not do

I did not read the bodies of five skills line by line (G12), and ran none of the commands the skills quote. The `smoke-ui` retire-or-replace choice is the Tech Lead's. The role-level skills are group 12.
