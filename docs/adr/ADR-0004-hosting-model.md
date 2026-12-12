# ADR-0004: Hosting model for topics

**Status:** Accepted (TL review t/1940#3, 2026-12-11) · **Date:** 2026-12-11
**Deciders:** PI (D-124, t/1931#5; also D-125, D-131, D-132). Tech Lead for the per-stamp resources and the snapshot's new home (t/1940#3).
**Context ticket:** t/1931 · **Design:** `docs/design/HLD-platform-topic-separation.md`

## Context

The hosted app serves one topic today. A single container app reads one data root
(`AI_TRIAD_DATA_ROOT`, `deploy/azure/main.bicep:1220`) and one GitHub data repository
(`GITHUB_REPO`, `main.bicep:1285`). Its blob containers, its sign-in setup and its admin list
(`main.bicep:690-762`, `:1273`) belong to that one topic. Staging is a second container app built
from the same template, with its own data repository and state (`main.bicep:1402-1409`, `:1656`).
Nothing in the server knows about a topic, a workspace or a tenant.

The PI's decision, in the PI's words: "One deployment per topic, all from the same image for
safety but record the fact intend to eventually do One shared service that hosts many topics so
we should bear that in mind as we do the design."

So this ADR records two things. The first is what we build now. The second is the intended end
state, and the rules that stop today's work from making it harder to reach.

## Decision

### 1. Now: one deployment per topic, all from one image

Each topic gets its own deployment, which this ADR calls a stamp. A stamp is a container app, its
data and state storage, its blob containers, its sign-in configuration and a pointer to one topic
pack (see the repository-layout ADR). Every stamp runs the same image at the same version. A
topic's data is isolated because no other stamp can reach its storage.

The AI topic's production deployment becomes the first stamp without being rebuilt. Its Azure
resource names keep `aitriad`, because renaming an Azure resource means recreating it.

### 2. Intended end state: one shared service that hosts many topics

This is a stated intent, with no date. It is not built now. No route, storage path or permission
check is rewritten for it as part of the separation work.

### 3. The image holds no topic

An image that serves every topic cannot contain one topic's content. A stamp learns its topic
from configuration: a topic id and the location of its pack. Today the image bakes in a
snapshot of the AI data as a fallback for GitHub outages (`taxonomy-editor/Dockerfile:298-302`).
That snapshot moves to each stamp's own state share. DeployAzure adds the share mount and its
refresh first, and Rosetta Stone then removes the snapshot from the Dockerfile (TL, t/1940#3).

### 4. Rules that keep the shared service reachable

These apply to new code and to code the separation work already touches. They do not call for a
rewrite of code that is otherwise left alone.

1. **The topic is passed in, never assumed.** Platform code receives a topic context (the topic
   id, its manifest, its data location, its repository) from its caller. It does not read the
   topic from an environment variable or from module-level state. Today's reads go through
   process-wide values (`taxonomy-editor/src/server/config.ts:100`,
   `lib/debate/taxonomyLoader.ts:128`, `taxonomy-editor/src/server/security/githubAppAuth.ts:243`),
   and one route rewrites the data root for the whole process
   (`taxonomy-editor/src/server/routes/data.ts:69`). The separation work puts these behind one
   resolver, so a shared service later changes one place.
2. **Stored data is keyed by topic.** A new stamp writes its blobs and state under a path that
   starts with its topic id. The AI stamp keeps its current layout (for example
   `users/{id}/debates`), and the resolver treats that layout as the AI topic's. Merging stamps
   into one store later is then a copy, with no key collisions.
3. **Records that leave a stamp name their topic.** Shared links, exports, analytics events,
   flight-recorder dumps and AI call logs carry the topic id. Node ids do not change.
4. **Permissions name their topic.** Admin lists, read-only lists and user tiers are modelled as
   a person, a topic and a role, even though each stamp holds one topic.
5. **Spend is metered by topic.** The free key pool's daily caps and any budget record the topic
   id with each call.
6. **In-memory state belongs to a topic.** Caches and singletons are either keyed by topic id or
   owned by the topic context.

### 5. A test keeps the door open

The platform's CI loads two small fixture packs in one process and checks that neither sees the
other's camps, taxonomy or personas. It runs at the library level and needs no server change.
When it passes, the engine can already host two topics, and the remaining work for a shared
service is in the server and the storage layer.

## Consequences

- **Each topic adds operating work and cost.** A stamp means another container app to deploy,
  watch and patch. Each stamp has its own identity, storage account and Key Vault, so that users'
  stored keys cannot cross topics (TL, t/1940#3). The Container Apps environment and the
  monitoring are shared. The spend for each new stamp is the PI's decision.
- **What a stamp costs depends on whether it really scales to zero.** DeployAzure's figures
  (t/1975#2, estimates from the bill and unit rates) are about $0.20 to $0.70 a month for an idle
  stamp, $2 to $10 for light use, and $40 to $118 if a replica stays up all day. The last case is
  how AI production behaves today. The budget in the template is $30 a month
  (`monthlyBudgetUsd`, `main.bicep:2036`), but the actual bill was $191, $169 and $143 for
  September to November 2026, 93% of it compute, because the production app is scaled to zero on
  paper and is kept running most of the time. A stamp must therefore be shown to scale to zero
  in practice before its cost is taken as small.
- **Alert rules are not cloned per stamp.** Today's 25 rules cost about $17 a month. A stamp
  that copied them would pay more for alerts than for everything else. Stamps share one rule set
  split by app name, or carry three or four rules of their own.
- **Deployment becomes parameterised by topic.** The template (`main.bicep`) and the deploy
  workflows take a topic and its pack location as inputs. One staging deployment serves the
  platform and keeps running the AI staging pack (HLD, "Azure").
- **There is no single place to browse all topics** until the shared service exists.
- **Addresses should survive the move.** If each stamp has its own hostname, a shared service can
  later answer on the same hostnames and existing links keep working. There is no custom domain
  today. The platform is now named Rosetta Stone (D-128), but buying a domain is a spend decision
  that has not been asked for or made.
- **One question is left open for the HLD.** In a shared service, is a person one identity across
  topics, with one stored API key? Stamps that share a Key Vault would already behave that way.

## Who provisions a stamp (D-125, decided 2026-12-11)

The PI decided that in the first year topics are created by partner teams the PI invites, with
the PI's own topics as the first milestone, and that the PI approves each hosted topic. For this
ADR that means three things.

- No stamp is created by self-service. A stamp is provisioned by us after the PI's approval, so
  the platform needs no sign-up, per-topic quota or moderation yet.
- A partner needs to administer their own topic without being an admin of ours. Rule 4 above
  (a person, a topic and a role) is therefore needed from the first partner stamp, not only for
  the shared service.
- A topic can exist with no stamp at all. The guided New Topic flow runs in the desktop app,
  backed by PowerShell commands, against a pack on the creator's machine. Hosting is a later,
  optional step for a topic.

## Whose pack and whose keys (D-131 and D-132, decided 2026-12-11)

A partner's pack lives in the partner's GitHub organisation (D-131). A hosted stamp for a partner
is still provisioned by us after the PI's approval, in our Azure subscription, and reads the
partner's repository through the GitHub App installed in their organisation. A partner who wants
to host in their own subscription can run the public image themselves. We do not support that in
the first year.

A partner pays for the AI calls that create and grow their topic, with their own key. The
project's key pool covers only reading and small debates (D-132). For a stamp this means the
following.

- A partner stamp holds no project-paid key for bulk work. Summarising, taxonomy drafting and
  long debates require the user's own stored key, which the app already supports.
- The project pool's daily caps are set per deployment today (`main.bicep:111-113`), so each
  stamp can have its own cap. Rule 5 therefore needs enforcement for the pool and recording for
  everything else.
- The free-tier key has one provider rate limit however many stamps use it. Several stamps
  sharing it will contend. Whether partner stamps share the pool or it serves our own topics
  only is decided when the first partner stamp is planned. It is not decided here.
- The PI's own pilot topic runs on the project's keys under a budget the PI sets after seeing an
  estimate. The estimate is in the HLD ("Cost of the pilot"). The PI set the ceiling at $100,
  released in two parts (D-136).

## Related decisions

The PI has since decided that topics are separate, with topic-qualified references (D-130). Rule
3 is therefore sufficient, and no shared records are designed now. The PI has also named the
platform Rosetta Stone (D-128). DeployAzure chooses the resource-name prefix for new stamps when
the template is split.

## Alternatives rejected

- **One shared service now.** Every route, storage path, cache and permission check would have to
  become topic-aware before a second topic could run, and a mistake could expose one topic's data
  to another. The PI chose the stamp model for safety and kept this as the end state.
- **Self-hosting only.** It removes the hosting cost and duty, but only technically able teams
  could adopt the platform, and we could not see or help with their instances.
