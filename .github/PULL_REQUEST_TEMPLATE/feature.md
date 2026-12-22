Tier: T1

<!--
Feature PR template (t/2862, t/2563). READ BEFORE USING.

Use it only for a feature PR: branch `feat/t<N>-<slug>`, a change spanning 2+ owners or 3+ tickets (docs/pr-landing.md).
Every other PR (train, incident, docs) keeps the normal body: this file is NOT the default template.

HOW TO GET IT. GitHub cannot pick a template by branch name. With a folder of templates, you choose one:
  - web: open the compare page with `?template=feature.md` appended, e.g.
    https://github.com/<owner>/<repo>/compare/main...feat/t123-my-feature?expand=1&template=feature.md
  - CLI: `gh pr create --body-file .github/PULL_REQUEST_TEMPLATE/feature.md` (then edit), or paste this file.

WHAT THE CHECK READS. The first line is `Tier: T0`, `T1` or `T2` (docs/change-tiers.md): keep it as line 1, change it to your tier.
`enqueue-pr` counts tickets (`t/<N>` in any table cell) and owners (the column headed Owner or Author) from the tables in the body.
It needs 3+ distinct tickets OR 2+ distinct owners. The rows below hold a placeholder ticket (no number) and an EMPTY Owner cell, so they count as nothing
until you fill them (put the collaborator name in each Owner cell): an unedited template refuses at enqueue with the same message as an empty table.
Delete these comments before you submit if you like; the check ignores them.
-->

Feature: t/<parent ticket number>, <one line: what ships>
Feature lead: <collaborator name>

| Ticket | Owner | What this owner's commits change |
|---|---|---|
| t/<N> |  | <files or area> |
| t/<N> |  | <files or area> |
| t/<N> |  | <files or area> |

## What and why

<The feature in two or three sentences, for a reviewer with no context. Link the design or ruling ticket.>

## Review

- Reviewers: Quality; Second Opinion and the Tech Lead for T2.
- If the PR changes a gate file: the Tech Lead's or Security's approving review at the exact head, passed to `enqueue-pr` as `--gate-change-review=<id>`.
- Never push to this PR once it is armed or queued: run `node operations/devops/disarm-pr.mjs <owner>/<repo> <N>` first.

## Tests

<What you ran and what passed, in numbers.>
