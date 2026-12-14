# ADR-0004: Hosting model for topics

**Status:** Accepted 2026-12-11 (TL review t/1940#3). Amended 2026-12-14 for the PI's decision D-158, which replaces D-124 (TL review t/2155).
**Deciders:** PI (D-158, t/1931#27, replacing D-124; also D-125, D-131, D-132). Tech Lead for the conditions on the shared site (t/1931#26, p/471#144, t/2155#3 and #7) and for the resources of a separate deployment (t/1940#3).
**Context ticket:** t/1931 · **Design:** `docs/design/HLD-platform-topic-separation.md`

## Context

The hosted app serves one topic today. A single container app reads one data root
(`AI_TRIAD_DATA_ROOT`, `deploy/azure/main.bicep:1247`) and one GitHub data repository
(`GITHUB_REPO`, `main.bicep:1312`). Its blob containers, its sign-in setup and its admin list
(`main.bicep:715-808`, `:1300`) belong to that one topic. Staging is a second container app built
from the same template, with its own data repository and state (`main.bicep:1441`, `:1695`).
Nothing in the server knows about a topic, a workspace or a tenant.

On 2026-12-11 the PI chose one deployment per topic, all from one image, with one shared service
as the later goal (D-124). On 2026-12-14 the PI reversed the order, because each deployment adds
cost and administration. The decision, in the words the PI accepted: "One shared site for the
topics you run yourself, starting with energy policy. A separate site only for a partner who
needs its data kept apart." (D-158).

Nothing had been built for per-topic deployments when the decision changed. The Azure template,
the server and the image were as they were on 2026-12-11, and the only finished work was a cost
estimate (t/1975).

## Decision

### 1. One shared site hosts the topics the PI runs

The AI production deployment is that site. It is not rebuilt, and its Azure resource names keep
`aitriad`, because renaming an Azure resource means recreating it.

A site learns its topics from configuration, as a list in which each entry has a topic id and the
location of its pack (see the repository-layout ADR). A list with one entry is valid. The site
serves the AI topic alone until a second entry is added, and energy policy is the second.

A topic's own settings, such as whether it can be read without signing in, live in its entry.
Some state belongs to the site or to a person and has no topic. That is the feature flags, the
runtime configuration, the quota configuration, stored keys, the anonymous-session secret and
the sign-in allowlist (TL, t/2155#7).

### 2. A separate deployment only for a partner who needs its data kept apart

A separate deployment runs the same image at the same version, configured with one topic. It has
its own identity, storage account and Key Vault, so that no other deployment can reach its data
or its users' stored keys (TL, t/1940#3).

None is built now. The Azure template is split into a shared platform layer and a per-deployment
layer when the PI approves the first one, and not before.

### 3. The image holds no topic

An image that serves every topic cannot contain one topic's content. Today the image bakes in a
snapshot of the AI data as a fallback for GitHub outages (`taxonomy-editor/Dockerfile:305-309`).
That snapshot moves to the site's state share, which holds one snapshot per topic. DeployAzure
adds the share mount and its refresh first, and Rosetta Stone then removes the snapshot from the
Dockerfile (TL, t/1940#3).

### 4. Conditions on the shared site

The earlier version of this ADR listed six rules that kept a shared service reachable. They were
guidance for code the separation work touched. With D-158 they become requirements, in the form
the Tech Lead set (t/1931#26).

1. **The topic is resolved for each request, never for the process.** The server works out the
   topic from the request and every handler receives it. No "current topic" exists in module-level
   state or in an environment variable. Today's reads go through process-wide values
   (`taxonomy-editor/src/server/config.ts:100`, `lib/debate/taxonomyLoader.ts:128`,
   `taxonomy-editor/src/server/security/githubAppAuth.ts:319`), and one route rewrites the data
   root for the whole process (`taxonomy-editor/src/server/routes/data.ts:69`). Request-scoped
   storage may carry the topic id, and only the topic resolver and the storage factory read it. A
   request path that finds no topic there throws, and never assumes a default. Code outside a
   request, such as start-up, pollers and command-line tools, passes the topic explicitly.
   Handlers still receive a topic context and pass it down (TL, t/2155#7).
2. **Each topic's data and credentials are kept apart.** A topic's blobs and state live under a
   prefix of its own inside the existing containers. The AI topic keeps its current layout (for
   example `users/{id}/debates`, and its sources and claims), which the resolver treats as the AI
   topic's, so no stored AI data moves. A topic's data repository and the credentials for it are
   named by that topic's entry, and a topic whose credentials are missing fails closed. Every
   path built from a topic's settings passes the same containment check. Every blob prefix,
   branch name and cache key that holds a topic id is built from the validated id through one
   helper. Anonymous sessions are per topic. A restore writes into the same topic's prefix and
   refuses a mismatch. A test proves that one topic cannot read or write another's data.
3. **Everything keyed or recorded names its topic.** Cache keys, analytics events and log lines
   carry the topic id. So do records that leave the site, such as shared links, exports,
   flight-recorder dumps and AI call logs. The topic recorded is the resolved request's, never a
   field the client sent. Node ids do not change. Limits that guard against abuse are the
   exception, and stay site-wide. The per-user daily limit, the free key pool's caps and the
   per-address limit count a person's use across every topic, and the topic appears in their
   reporting only. A cap for each topic would let a person multiply a limit by switching prefix
   (Security, t/2155#4).
4. **A failure stays inside its topic.** An invalid or absent manifest for one topic gives that
   topic's error and never degrades another topic. The built-in AI manifest is a fallback for the
   AI topic only, and every other topic fails closed. Removing or renaming a topic makes its data
   unreachable, and never the default topic's. The public `/readyz` answers one up or down for
   the platform and the default topic, and the state of each topic is shown to signed-in admins
   only. A topic other than the default that is down does not fail a deploy. It raises its own
   alert, and a topic is checked on staging before it is added to production.
5. **Roles are per topic.** An admin of one topic is not thereby an admin of another. Admin lists,
   read-only lists and user tiers are stored as a person, a topic and a role from the first day.
   A record whose topic is missing, empty or unknown grants no role. Today's lists are converted
   once, by a script with a test, and not by a default applied when they are read. Enforcement
   of the distinction may wait while the PI's own team holds every admin role on every topic of
   the site. It must be in force before any topic has an admin who is not an admin of all of
   them (TL, p/471#144).
6. **A single-topic deployment stays deployable.** The same image starts with one topic in its
   list and the per-deployment resources of section 2, so the isolated option is kept for a
   partner who needs it.

Conditions 1 to 4 and 6 are met before a second topic is served in production. Condition 2 cannot
wait even though every topic on the site is the PI's. Its purpose there is integrity: a routing
mistake could write energy policy data into the AI topic's store.

**Topics on one site share an origin, and so share trust.** They have one cookie, one browser
storage and one screen for stored keys. A script injected through one topic's text would run
against every topic and against that screen. The content sanitizer is therefore a boundary
between topics (Security, t/2155#4).

The change to the server is T2. Security reviews conditions 2 and 5.

### 5. How a request names its topic

A topic's pages and API calls carry a path prefix, `/t/<topic-id>/`. A request without the prefix
belongs to the site's default topic, a site setting whose value on our site is `ai-policy`. Every
existing AI address, shared link and API client therefore keeps working unchanged.

The default topic does not bring back a process-wide topic. The resolver reads the setting for a
request that has no prefix, and the handler receives a topic either way.

Three rules keep the default from hiding a mistake (TL, t/2155#3).

1. **An unknown prefix is an error.** A prefix whose topic id is malformed, or is not in the
   site's list, gets a 404 and never falls through to the default topic. The 404 names the id
   only when the id passes the pattern check. Otherwise it says "Unknown topic", and the log
   records the id escaped or hashed (TL, t/2155#7).
2. **The id is checked before it is used.** The topic id in a prefix passes the same pattern
   check as the manifest's `topic.id` before any lookup. The prefix is then stripped once, so
   that the sign-in gate, the public-path check, the rate limiter and the router all see the
   same path.
3. **The client builds every address through one helper.** The helper takes the topic and
   returns the page or API address, so a page under `/t/energy-policy/` cannot issue a call
   without its prefix. A test asserts that every request from a non-default topic's page carries
   that topic's prefix.

Naming a topic by hostname was the alternative. It needs a custom domain, which is a spend
decision that has not been asked for, and it would add an address to the sign-in providers for
each topic.

What a visitor sees at the site's root is a product decision for the PI. It could stay the AI
topic, or become a list of topics. It is raised as a decision item with the phase 6 design, and
until then the root shows the AI topic.

### 6. One person, one sign-in, one stored key

The shared site has one sign-in configuration. A person is therefore one identity across the
site's topics, and signs in once. A stored API key belongs to the person, and stays in the site's
Key Vault as it does today. Roles and tiers are per topic (condition 5). A call made with a
person's own key is still logged and counted under the topic it was made for (condition 3).

This answers the question the earlier version left open. A separate deployment has its own
sign-in and its own vault, so its users and their keys are not reachable from our site.

### 7. Tests that hold the line

- **Two packs in one process, at the library level.** The platform's CI loads two small fixture
  packs and checks that neither sees the other's camps, taxonomy or personas. It was planned for
  phase 4 and is now a precondition of the server work.
- **Two topics in one server.** A server test starts with two fixture topics and writes through
  each of them in turn. It shows, in both directions, that a request for one topic cannot read or
  write the other's blobs, caches or data repository (condition 2). Staging serves the AI staging
  pack and a fixture pack, so the deployed site is exercised with two topics before production
  is.
- **One topic alone.** CI starts the image with a single entry in the list and runs the smoke
  test (condition 6). This is also how production runs until energy policy is added.

## Consequences

- **A topic on the shared site adds no deployment.** Its Azure cost is its storage. The
  per-deployment figures from DeployAzure (t/1975#2) now describe a partner's separate deployment
  only: about $0.20 to $0.70 a month idle, $2 to $10 with light use, and $40 to $118 if a replica
  stays up all day.
- **The site's own bill is a separate matter.** The budget in the template is $30 a month
  (`monthlyBudgetUsd`, `main.bicep:2075`), and the actual bill was $191, $169 and $143 for
  September to November 2026, 93% of it compute, because the production app stays running most
  of the day. A second topic also holds its taxonomy and embeddings in memory. That cost has not
  been measured, and DeployAzure estimates the replica size for two topics before energy policy
  is added.
- **Topics are kept apart by code.** Separate deployments isolated a topic by construction. On
  the shared site the isolation is the server's to get right, which is why the change is T2 and
  why condition 2 has a test.
- **One outage or one bad deploy affects every topic on the site.** The rollout order stays
  staging, then production, each with its smoke test and automatic rollback.
- **The server that runs the AI topic is the code that changes.** Each slice is proved against
  the AI baselines with one topic configured, before a second topic exists.
- **The template split waits.** The risk of recreating an AI resource during the split, and the
  what-if gate against it, move to the first separate deployment.
- **The free key pool is shared.** Its daily caps are set per deployment today
  (`main.bicep:106-117`). On the shared site they stay site-wide, and each call records its
  topic for reporting (condition 3). The provider's rate limit is one limit however many topics
  use the key.
- **Spend needs a meter that cannot be switched off.** The PowerShell call log is off unless an
  environment variable enables it (t/1951#2). The phase 6 design says what meters a hosted
  topic's spend.
- **A place to browse all topics becomes possible.** Whether one is built is the PI's decision.
- **Moving a topic changes its address.** A topic that later leaves the shared site for its own
  deployment gets a new hostname, unless a custom domain exists by then. Its stored data moves as
  a copy of its prefix (condition 2), and its pack is already in its own repository.

## Who provisions a topic (D-125, decided 2026-12-11)

The PI decided that in the first year topics are created by partner teams the PI invites, with
the PI's own topics as the first milestone, and that the PI approves each hosted topic.

- Nothing is created by self-service. A topic is added to the shared site's list, or a separate
  deployment is provisioned, by us after the PI's approval. The platform needs no sign-up,
  per-topic quota or moderation yet.
- A partner's topic may join the shared site only when per-topic admin rights are enforced
  (condition 5). Whether a given partner's topic goes on the shared site or gets its own
  deployment is decided when the PI approves hosting it. Topics on a site share an origin
  (section 4), so admitting a partner's topic also extends trust to its content, and Security
  reviews that before the PI decides.
- A topic can exist with no hosting at all. The guided New Topic flow runs in the desktop app,
  backed by PowerShell commands, against a pack on the creator's machine.

## Whose pack and whose keys (D-131 and D-132, decided 2026-12-11)

A partner's pack lives in the partner's GitHub organisation (D-131). Our site, or a deployment we
provision for the partner, reads that repository through the GitHub App installed in their
organisation. Installing the App for a new pack's repository is the PI's step in either case. A
partner who wants to host in their own subscription can run the public image themselves. We do
not support that in the first year.

A partner pays for the AI calls that create and grow their topic, with their own key. The
project's key pool covers only reading and small debates (D-132).

- A partner's topic holds no project-paid key for bulk work. Summarising, taxonomy drafting and
  long debates require the user's own stored key, which the app already supports.
- Whether partner topics share the project's pool, or it serves our own topics only, is decided
  when the first partner topic is planned.
- The PI's own pilot topic runs on the project's keys under the ceiling the PI set, $100 released
  in two parts (D-136).

## Related decisions

Topics are separate, with topic-qualified references (D-130), so no shared records are designed.
The platform is named Rosetta Stone (D-128). DeployAzure chooses the resource-name prefix for a
separate deployment when the template is split.

## Alternatives rejected

- **One deployment per topic (D-124).** This was the decision from 2026-12-11 to 2026-12-14. It
  isolates topics by construction and changes the server least. The PI set it aside because every
  topic would add a site to pay for, deploy, watch and patch, and three steps of the PI's own.
- **One shared site for every topic, partners included, with no separate option.** A partner who
  needs its data kept apart would have no answer, and the isolated design confirmed on t/1940#3
  would be lost.
- **Self-hosting only.** It removes the hosting cost and duty, but only technically able teams
  could adopt the platform, and we could not see or help with their instances.
