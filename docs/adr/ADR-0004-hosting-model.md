# ADR-0004: Hosting model for topics

**Date:** 2026-12-11  **Last updated:** 2026-12-23  **Author:** Platform Architect

**Status:** Accepted 2026-12-11 (TL review t/1940#3). Amended 2026-12-14 for the PI's decision D-158, which replaces D-124 (TL review t/2155). Amended 2026-12-21 for the decisions and rulings of the week of 2026-12-14 (t/2184). Amended 2026-12-23 for Security's rule on what opening a topic publishes (t/3070), and for what a topic that offers reading only may leave until later (t/2172#75).
**Deciders:** PI (D-158, t/1931#27, replacing D-124; also D-125, D-131, D-132, D-160, D-161, D-195, D-208, D-211, D-212). Tech Lead for the conditions on the shared site (t/1931#26, p/471#144, t/2155#3 and #7), for the storage layout (t/1951#8 and #10) and for the resources of a separate deployment (t/1940#3).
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

The list is one environment setting on the deployed revision, `SITE_TOPICS`, written by the
deployment template. Adding or removing a topic is therefore a reviewed deploy that goes to
staging first. While the setting is absent, the server derives a list of one entry from today's
settings and logs a `WARN` (`taxonomy-editor/src/server/topicRegistry.ts`). An absent setting can
only ever mean one topic. The change that first adds a second topic also sets
`SITE_TOPICS_REQUIRED`, and from then on a start without the list fails. A dropped setting or an
older template then cannot bring the site up serving the AI topic alone (TL, p/471#151).

A topic's own settings live in its entry (`lib/topic/siteTopics.ts`). Four of them have a default
chosen so that a forgotten field is the safe case.

- `anonymousReading` says whether the topic can be read without signing in. Absent means no.
  Setting it also publishes the topic's prompt wording and personas (section 8).
- `readers` lists the people who may read a topic that is not public (D-211). Absent means an
  empty list, which is admins only.
- `tools` says which tools the topic offers beyond reading (D-212). Absent means none.
- `derived` says whether the topic's derived files (its embeddings, dictionary, entities,
  organizations and edges) must exist for the topic to report ready. It is `required` or
  `optional`, and absent means required. An operator marks a new pack `optional` until it has
  produced those files (t/2420).

Section 8 says how the first three are used.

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

An image that serves every topic cannot contain one topic's content. Today the image copies in a
snapshot of the AI data (`taxonomy-editor/Dockerfile:305-309`). The comment on that layer calls it
a fallback for GitHub outages, but no code reads it. The layer is removed (t/2179), and nothing
replaces it.

**Amended 2026-12-17.** The first version of this section said that the snapshot was a working
fallback and that it would move to the site's state share, one snapshot per topic. I wrote that
from the Dockerfile's comment without checking that anything read the copy. TaxonomyServer found
the gap while preparing the site for a second topic (t/2547). The Tech Lead amended his ruling on
t/1940#3: the unread copy leaves the image and no per-topic snapshot is built (p/471#271). The PI
then decided that no fallback for a GitHub outage is built (D-208, option (a)). The site has none
today and none is planned.

**What happens when GitHub cannot be reached.** This is the account of ServerStorage, who owns
the code (t/2551#4), with the fix that reached production on 2026-12-18 (#7847).

- A replica that is running and has loaded its data keeps serving that data and refuses edits
  (as recorded in D-208).
- A replica that starts during the outage has nothing to serve. Production keeps no cache
  between starts (`TAXONOMY_CACHE_DIR` is a path inside the container, `deploy/azure/main.bicep`),
  so visitors get an error until GitHub is back.
- That replica now reports `failed` on `/healthz` and `/readyz`, retries the load on every poll,
  about once a minute, and becomes ready by itself
  (`taxonomy-editor/src/server/storage/githubAPIBackend.ts`, `attemptLoadRecovery`). Before the
  fix, a replica that started with no token never retried and stayed down, or served data that
  never updated, until someone restarted it.
- A start in which `initialize` itself throws still does not recover without a restart (t/480).

The staging rehearsal showed the failed state and the retry loop about every 60 seconds, and a
clean start (t/2551#21). Recovery on one deployed replica, from a failing token to a working
one, was not rehearsed, because it needs a vault role nobody was given. A unit test covers it.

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

   One exception exists, and it is scoped (TL, p/471#284; t/1970#23). A renderer document serves
   one topic for its whole life: a topic switch is a full page load on the site and a restart on
   the desktop. Its entry point may therefore bind the document's topic once, for store actions
   that no caller can hand a topic to (`taxonomy-editor/src/renderer/topic/documentTopic.ts`).
   Reading the binding before it is bound throws. A second bind with a different topic throws.
   Components still read the topic from the provider. The files allowed to read the binding are
   listed in a guard test (`documentTopic.guard.test.ts`). The exception covers the taxonomy
   editor's renderer, and Summary Viewer's if it ever needs it (it does not today, p/495#24). It
   covers nothing in the server, the libraries or the desktop main process.
2. **Each topic's data and credentials are kept apart.** Other topics are stored beside the AI
   topic, never inside it. On the file share each has its own root under `/mnt/topics/<id>/`. In
   blob storage there are two containers for all topics other than the default, split by who may
   read: one for data private to a person and one for data already published. A kind of data is
   published only if it can be read without signing in today. Blob names are
   `<kind>/<topicId>/...`, kind first, so that one deletion rule per kind covers every topic.
   One helper builds the name, and the containment check asserts both segments. Production and
   staging each have their own share and containers, created once and not per topic (TL,
   t/1951#8 and #10; Security, t/2178#13). No topic's root is inside another's, and the site's
   list is refused if one is. The AI topic keeps its current layout (for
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
   the platform and the default topic, and the state of each topic is shown to admins and
   operators only, never to the public. A topic other than the default that is down does not fail a deploy. It raises its own
   alert, and a topic is checked on staging before it is added to production.

   As built: once the site's list is written out, `/readyz` decides the embeddings part of its
   answer from the default topic's own file, and no longer from a constant of the AI pack
   (`taxonomy-editor/src/server/topicEmbeddingsReadiness.ts`). The state of every topic is in the
   admin health view, which admins and operators may read. It gives a code from a closed list
   and a fixed sentence, never the error text (Security, p/93#463). A topic that is being served
   from the built-in manifest is marked there too, with one of two fixed words and the manifest
   validator's code (#8058). The server also logs one state line a minute for each topic other than
   the default, which is what the topic alert reads (`topicReadinessReporter.ts`, t/2437).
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

**What a topic that offers reading only may leave until later** (amended 2026-12-23, t/2172#73 and
#75). Section 8 lets a topic open with reading alone (D-212). Four parts of conditions 2 and 3
serve only the routes that save or share:

- anonymous sessions per topic;
- the wiring of the per-topic user stores;
- the share caps counted over every topic;
- the topic in share links and exports.

A second topic may be served before these are built, as long as every route that saves or shares
refuses it. The server does this by the class of the route. A route classed `default-only`, or
with no class, answers 403 for any topic but the default
(`taxonomy-editor/src/server/routeTopicClasses.ts`). The four parts are finished before the first
such route opens to a second topic (t/3093, t/2176). The order matters. Until the user stores are
wired, a store asked under another topic answers with the default topic's own folders
(`taxonomy-editor/src/server/storage/userStoreScope.ts`), and the route class is the only thing
that prevents it.

Everything a reading page uses is still required first. That covers the topic's own repository
and its base branch, every cache a reading route reaches, and the topic on each analytics event.

**What a topic keeps on the site can be rebuilt.** A pack's source is always a git repository,
and nothing that cannot be rebuilt is kept in a topic's state directory. Losing a topic's root on
the share then loses no work: the pack is synced again from its repository. This is the recovery
rule of the phase 6 gate (t/2182, precondition 14). The site's own state that cannot be rebuilt,
such as the list of authorized users and the feature flags, belongs to no topic. It moves from
the file share to versioned blobs (D-195, `docs/design/site-state-to-blob.md`).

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

What a visitor sees at the site's root is decided (D-160, 2026-12-14). The root stays the AI
topic, exactly as today, while energy policy is a pilot. The PI accepted two later steps, each a
new decision when its time comes: a section on the AI Home that lists the other topics, when the
pilot should be shown to AI visitors, and a list of topics as the front page, at about four
topics. The canonical address of the default topic is the one without a prefix (TL, p/471#156).

### 6. One person, one sign-in, one stored key

The shared site has one sign-in configuration. A person is therefore one identity across the
site's topics, and signs in once. A stored API key belongs to the person, and stays in the site's
Key Vault as it does today. Roles and tiers are per topic (condition 5). A call made with a
person's own key is still logged and counted under the topic it was made for (condition 3).

This answers the question the earlier version left open. A separate deployment has its own
sign-in and its own vault, so its users and their keys are not reachable from our site.

### 7. Tests that hold the line

- **Two packs in one process, at the library level.** The platform's CI loads two small fixture
  packs and checks that neither sees the other's camps, prefixes, file map or loaded taxonomy.
  This is phase 4 A (t/2202), which needs nothing from phase 3, and it is the precondition of the
  server work. Personas join the test in phase 4 B, after phase 3 has moved them into the pack
  (TL, p/471#181).
- **Two topics in one server.** A server test starts with two fixture topics and writes through
  each of them in turn. It shows, in both directions, that a request for one topic cannot read or
  write the other's blobs, caches or data repository (condition 2). Staging serves the AI staging
  pack and a fixture pack, so the deployed site is exercised with two topics before production
  is.
- **One topic alone.** CI starts the image with a single entry in the list and runs the smoke
  test (condition 6). This is also how production runs until energy policy is added.

### 8. What the site serves for a topic

**Every route has one class, and one gate reads it.** The classes are in one table
(`taxonomy-editor/src/server/routeTopicClasses.ts`, t/2170 B0).

| Class | Meaning | Under a topic other than the default |
|---|---|---|
| `topic` | Answers from the request topic's own data | Served |
| `site` | The same for every topic, such as sign-in, health and stored keys | Served |
| `default-only` | Still reads the default topic's data | Refused with a fixed 403, code `topic_route_unavailable` |

A route with no class fails a test, so nothing is classed by omission. A route moves from
`default-only` to `topic` in the same change that makes its handler read the request's topic. On
2026-12-21 one route is `topic`, and the 20 routes the reading pages need are being converted
(t/2170 step B, list on t/2584).

**Who may read a topic is decided once, at that gate.** A topic whose entry sets
`anonymousReading` is public. For any other topic the PI decided that only the people named in
its `readers` list, and admins, may read it (D-211, option (b)). To everyone else such a topic
must look exactly like one that does not exist: the same 404, body and headers. That holds in
production today for a caller who is not signed in, at the routes and at the socket upgrade
(#7916). On staging, a test-persona header with a malformed value can answer 401 before that
check; the header does nothing in production (Security, t/2184#30). The check for
a signed-in person who is not a reader is built (t/2590).

**Opening a topic to anonymous readers publishes its prompt wording and its personas**
(Security, t/3070#4). The Debate and Chat pages build their prompts in the browser, so
`GET /api/topic/personas` gives every wording slot and every persona file to anyone who may read
the topic. The server holds nothing back, and no mark in the pack makes one slot private. Before
a topic is added to the list, whoever adds it checks four things.

- **`anonymousReading: true` is chosen knowing that it publishes both.** Count them as public
  even while the topic offers neither Debate nor Chat. The route refuses such a topic, and
  offering either tool later opens it.
- **A topic whose wording must not be public has `anonymousReading` false.** Its `readers` list
  then names who may read it besides admins. An empty list means admins only.
- **Such a topic is never the site's default topic.** The gate lets every caller read the
  default topic, whatever its entry says.
- **Neither file ever holds a secret, personal data or unreleased material,** whatever the
  settings are.

**A hosted pilot topic offers reading only** (D-212, option (a)). A visitor can browse the
taxonomy, open a node with its sources, and search. Debates, op-eds, chat and community sharing
are added later, one at a time, each by a decision of the PI.

The entry's `tools` field carries that. It is the word `all` or a list of tool ids from one
shared list (`TOOL_TAB_IDS`, `lib/topic/schema.ts`). Reading is always offered and is not an id.
The page learns its topic's tools from the client configuration and hides a tool that is not
offered (`docs/ux/pilot-topic-reading-only.md`). Hiding is presentation. The refusal of a
`default-only` route is what enforces it, and it will stay the enforcement until a tool other
than reading has `topic` routes. Each such route then names its tool, and the gate checks the
entry (t/2593).

An absent `tools` means reading only, so that a forgotten field never offers a tool. The list the
server derives while `SITE_TOPICS` is absent gives the AI topic `all`. The first list that is
written out must say `all` for the AI topic too, or its pages would hide every tool from that
deploy on. The release that writes it checks this before and after the apply (t/2652).

## Consequences

- **A topic on the shared site adds no deployment.** Its Azure cost is its storage. The storage
  for topics other than the default is created once: one file share, two blob containers and one
  alert rule that fires when such a topic is down, for production, and the same share and
  containers for staging. The PI approved that at about $1 to $2 a month (D-161). The figure is
  DeployAzure's estimate from December's bill lines, and most of it is the alert rule. The
  per-deployment figures from DeployAzure (t/1975#2) now describe a partner's separate deployment
  only: about $0.20 to $0.70 a month idle, $2 to $10 with light use, and $40 to $118 if a replica
  stays up all day.
- **The site's own bill is a separate matter.** The budget in the template is $30 a month
  (`monthlyBudgetUsd`, `main.bicep:2075`), and the actual bill was $191, $169 and $143 for
  September to November 2026, 93% of it compute, because the production app stays running most
  of the day. A second topic also holds its taxonomy and embeddings in memory. DeployAzure's
  estimate is that a second topic of the AI topic's size needs no more memory. A topic about four
  times larger would need an increase of roughly $3 a month, asked for separately (D-161).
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
  a copy of its root on the share and of its blobs (condition 2), and its pack is already in its
  own repository.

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
