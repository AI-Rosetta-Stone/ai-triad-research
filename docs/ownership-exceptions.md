# Ownership exceptions

**What this is.** Interweave's `resolve-owner` (org-chart app) answers "who owns this path" by folder: a
path's owner is its **deepest claiming role folder**, with the team root as the floor. It can't express an
owner for a single file inside a folder no role claims. The main case is `.github/workflows/`, which GitHub
requires to stay where it is, so every workflow there resolves to the team root.

**Rule:** for any path in this table, **the table wins over `resolve-owner`**. Before you edit a file under
`.github/workflows/`, or any other path listed here, check the table first. Ping the owner it names, and
the required reviewer where one is named.

Rulings by the TL (p/7#131, recorded on t/220). To change a row, get a TL ruling and edit this file.

| Path | Owner | Required reviewer | Why |
|---|---|---|---|
| `.github/workflows/base-image.yml` | Docker | | Image build and pin lifecycle |
| `.github/workflows/container.yml` | Docker | | Image build and pin lifecycle (the earlier Azure claim is withdrawn; TL ruling) |
| `.github/workflows/check-base-pin-drift.yml` | Docker | | Image build and pin lifecycle |
| `.github/workflows/smoke-image.yml` | Docker | | Image build and pin lifecycle |
| `.github/workflows/nudge-container-build.yml` | Docker | | Image build and pin lifecycle |
| `.github/workflows/deployed-image-scan.yml` | DeployAzure | | Image security scanning (Trivy, t/222) |
| `.github/workflows/deploy-azure.yml` | Azure | DeployAzure | Production deploy pipeline (`operations/devops/azure`) |
| `.github/workflows/` (all of it, this repo's own workflows) | DevOps & Release | | CI and gate workflows; DevOps owns the trains and gates (TL ruling p/9#553, consistent with t/514#2). Rows above still override for their paths. |
| `.githooks/` | DevOps & Release | | Git hooks, including `post-checkout` and `pre-push`; DevOps owns them (TL ruling p/9#553, consistent with t/514#2) |
| `ai-triad-data` repo: `.github/workflows/*` (and `.github/scripts/*`) | DevOps Lead | | CI for the data repo, the same owner as this repo's workflows. `resolve-owner` has no answer outside this repo (TL ruling t/514#2, 2026-11-24) |
| `ai-triad-data` repo: `taxonomy/Origin/policy_actions.json` (the policy registry) | Comp-Linguist | | The registry of policy actions (`pol-*`) is Comp-Linguist's data, the same owner as the policy-coverage work (TL ruling on t/2896, p/7#1160). `resolve-owner` has no answer outside this repo, so it had no route. |
| `PRDoctor` repo (`jpsnover/PRDoctor`, local `C:\Users\jsnov\repos\PRDoctor`) | DevOps Lead | PI merges | The PR-diagnosis tool is the PI's personal repo; changes reach it as patches the PI merges, and no agent pushes to it. `resolve-owner` has no answer outside this repo (PI decision 2026-12-03, t/1062#2 and t/1062#4) |

**Everything else** under `.github/workflows/` with no row here stays with the team root, whatever
`resolve-owner` answers, until a role claims it through a TL ruling recorded here.

## A data change that turns a required check red (TL ruling, t/2811#12)

For the "AI pack compatibility" check, when a commit in `ai-triad-data` turns it red:

- **DevOps & Release** notices it, confirms that `main` without the PR is red too, and routes it.
- **A data check is red** (camp files, named files, schemas, loading, organization integrity): the fix goes to the assignee of the ticket named in the data commit's title, because all agents share one login. For a bot commit, it goes to DevOps Lead.
- **A PowerShell/TypeScript parity check is red:** the fix goes to the owner of the code. An owner who can't tell which side is wrong asks the Tech Lead.
- **Not fixed one hour after routing:** ask the Tech Lead for the go to revert the data commit through a PR in that repo. If the commit carried a PI decision, the Tech Lead tells the PI the same day.
- **Nobody loosens a gate to get past it.**

## Refactoring exception (PI decision 2026-12-02, t/1036)

Refactorer may edit any role's source files, but only for behaviour-preserving refactors (complexity, duplication, structure, naming, dead code). Ownership doesn't move: `resolve-owner` still names the owner, and the owner is a required reviewer on every Refactorer PR that touches their files. A change in behaviour, contract or schema is not a refactor and stays with the owner. Other roles don't do standalone refactors; they file a ticket for Refactorer.
