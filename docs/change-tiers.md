# Change Tiers and Decision Rights (t/4092, PI-approved 2026-10-07; amended 2026-12-15, D-179)

The full rules behind root `AGENTS.md` → "Change Tiers and Decision Rights". This text moved out of the root file unchanged, to cut the instruction tokens every agent loads every session. It is still binding. Read it before you choose a tier, open a consult, apply or clear `consult-hold`, approve a T2 PR or raise an ask to the PI.

**Declare the tier in the PR body's first line: `Tier: T0`, `T1` or `T2`.** A PR touching a T2 path must declare T2. That is enforced by the tier check (t/4103, advisory until promoted); until then the TL spot-checks. When the tier is otherwise unclear, choose **T1**, not a consult.

- **T0 (default):** features, fixes, refactors, tests, docs, dependency bumps, warn-only checks, and additive optional fields nothing branches on. Green CI, then auto-merge. No consult, hold or TL review.
  - **To ask for a review of a T0 change, write `Requires: Quality` (or another reviewer role) on its own line in the PR description. Do not raise the tier to get a review.** This is a request for that role's check, not a change of tier; the change is still judged as T0. The gate holds the change until that role approves the head.
  - An additive field is T0 only if its definition carries a point-of-use exemption note with its lapse condition. The model is `lib/ai-client/types.ts`: *"NO consumer branches on it… THE EXEMPTION LAPSES the moment a consumer branches on it."* Written-and-never-read is forensics; written-and-compared is semantic.
- **T1:** a new cross-role contract or shared type, a schema field a consumer reads, the **first branching reader of a previously exempt field**, or a new non-blocking gate. The owner plus one reviewer (Quality round-robin, `docs/review-routing.md`) approve on the PR, then auto-merge.
- **T2 (the only consult class):** making a gate blocking, a breaking schema or data-shape change, auth or secrets, writes to production or corpus data (except small link repairs, D-254, under PI delegations below), or anything that takes more than a sprint to undo.
  - One Second Opinion round (`main.engineering-second-opinion@ai-triad-research.orca.local`), time-boxed to **2 hours**. Send the proposal, alternatives, what's at stake and the evidence; the reply is Recommendation / Key risks / Conditions / Dissent.
  - **Silence never approves.** After the time-box, the PR goes to the T2 human approver marked "SO did not review", and the approver decides knowingly. An unreachable SO backend is an infra issue for Orca Support; it neither blocks nor waives.
  - Conditions name the files they edit **and the files their logic depends on**. A new head needs re-confirmation only if it touches one of those.
  - Apply the **`consult-hold` label** (the required context `consult-hold-guard` enforces it for every merge path) and a one-line comment naming the open conditions. Human approval is required: the PI, or the TL when the SO has cleared the exact head (t/4096#58). SO dissent or no SO review → the PI. Merge pinned with `node operations/devops/enqueue-pr.mjs <owner>/<repo> <N>` (t/4740).
  - **Rule B enforces the SO round mechanically (t/2578):** a declared T2 fails merge-approval rule B unless the SO slot -- a Second Opinion approval, or the documented `Approved (PI via ticket): <sha> t/N#M` form that consult-hold-guard accepts at head ("Silence never approves" above) -- and a Tech Lead approval sit at the head. tier-check applies `consult-hold` automatically for declared and forced T2 and removes it on a TL approval at the head. (#7888 merged 2026-12-18 on a Security approval alone, with no TL approval and no label; this closes that gap.)
- **Clarifications of the tier definitions (D-179):**
  - A contract, shared type or command-line tool that no other role reads or calls yet is T0. It becomes T1 in the change where a second role first uses it.
  - A check that only logs is warn-only and T0. A check that pings or wakes someone is a non-blocking gate and T1.
  - A new refusal inside a tool or cmdlet, which stops a run, is a new blocking check and T1. (Making a CI or merge gate blocking stays T2.)
  - A change to what a gate does is T1 or higher, a revert included.
  - A security-relevant change (a trust boundary, or how a credential is shown or logged) is T1 even inside one role. (Auth and secrets stay T2.)
- **Incident remediation is an automated check, test or platform fix.** A new prose rule needs a second occurrence, an owner and a review-by date.

**Only the PI decides:**
- spending and accounts;
- credentials and secrets policy;
- product and UX direction;
- research claims and publication;
- deleting production data;
- adding or removing roles;
- repo and branch-protection settings.

**PI delegations (2026-11-11, t/337; 2026-12-09, D-92):**
- **Production deploys** (D-92, 2026-12-09, t/1703): the TL approves a prod deploy, as a ticket comment naming the exact 40-hex SHA, once every automated gate has passed (CI, staging deploy and smoke, persona matrix, what-if verdicts, preflight, pinned digest). The GitHub `production` environment has no required reviewers, and the automatic rollback stays. Spend, credentials, deleting production data and branch protection stay with the PI.
- **AI spend up to $10 per experiment** (evals, pilots, re-validation runs on temp roots, no corpus write): the TL approves on the ticket and lists it in the next PI digest. Above $10, or any corpus write, stays with the PI.
- **UX polish within a PI-approved spec:** Design decides and records it on the ticket with screenshots; the PI sees it in the digest. New features or direction changes stay with the PI.
- **Small link repairs in the research data** (D-254, 2026-12-23, t/3002): the TL approves a data PR that only removes a blank or broken link, or corrects a mistyped node ID, between a summary and a taxonomy node. At most 10 links per PR, with no change to wording, claims, numbers or taxonomy nodes. Quality compares before and after. The PR is T1, needs no Second Opinion round, and the TL lists it in the next PI digest. Every other corpus write stays T2 with the PI's go; repairs are never split to fit the limit.

Everything else is decided by the owning role, or the TL if roles disagree, and recorded on the ticket.

**Asks to the PI** go in one daily TL digest. Agents send each ask to the TL as one `PI-ASK:` message per ticket (t/1057). Every ask and every digest item has four parts, and the TL returns an ask that is missing one:
1. **What's needed:** the decision, precisely and concisely, in plain words.
2. **The top 2-3 choices,** each with its pros and cons.
3. **A recommendation** with its reason.
4. **The default** if the PI doesn't answer, or "no default" for T2, PI-only and incident items. A default takes effect by a stated time.

Example (digest 2026-12-03, item 3):
> **Raise the anonymous-debate caps on staging and prod (t/723).** *Needed:* set `sessions.anonDebateSaveMaxBytes` to 3145728 and `sessions.anonDebateCallCeiling` to 250 in the Runtime Config panel, because a full Quick Take can exceed today's caps and lose the debate. *Choices:* (a) raise both: finished Quick Takes stop failing; costs somewhat more storage per anonymous session (swept within 24 h) and slightly more free-tier AI calls. (b) leave the caps: no extra cost; some anonymous Quick Takes fail to save. *Recommendation:* (a), since the 24 h sweeper condition is met. *Default:* (b), the caps stay as they are. **Defaults never apply to T2 approvals, anything on the PI-only list, or active security incidents.** Those wait for an explicit answer and are re-raised in each digest until answered.
