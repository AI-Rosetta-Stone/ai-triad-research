// ── Monitoring module (t/75) ──
// The alert rules and the action group they notify, moved out of main.bicep UNCHANGED so that they can
// also be applied by themselves (deploy-infra.yml, PI decision "t/75 C", t/75#4) without touching an app.
// main.bicep calls this module, so a full deploy applies exactly what it always did.
//
// What is deliberately NOT here (Second Opinion's binding conditions, t/75#3): the Key Vault audit
// diagnostic setting (kvDiagnostics) and the budget. Both stay in main.bicep and ride the full deploy.
//
// Condition 1: alertEmail has no default and cannot be empty, and every alert names the action group
// unconditionally. Before the move, an empty budgetAlertEmail turned all the alerts' action groups into
// [], as a quiet Modify: every alert would have kept firing, to nobody.

@description('Azure region for the alert rules. The action group is global.')
param location string

@description('Resource tags, the same object main.bicep applies everywhere.')
param tags object

@description('Resource id of the Log Analytics workspace the log alerts query.')
param logAnalyticsWorkspaceId string

@description('Name of the PRODUCTION container app. The log queries filter on it, so staging noise cannot fire a prod alert.')
param prodContainerAppName string

@description('Resource id of the PRODUCTION container app, the scope of the metric alert.')
param prodContainerAppId string

@minLength(3)
@description('Where every alert is sent. No default and never empty: an alert with no recipient is worse than a failed deploy (t/75#3 condition 1).')
param alertEmail string

// ── Container Restart Loop Alert ──
// Fires when a revision has 5+ restart events in 10 minutes.
// Uses the Log Analytics workspace connected to the Container Apps Environment.

resource restartAlertActionGroup 'Microsoft.Insights/actionGroups@2023-09-01-preview' = {
  name: 'ag-aitriad-restart-alert'
  location: 'global'
  tags: tags
  properties: {
    groupShortName: 'RestartLoop'
    enabled: true
    emailReceivers: [
      { name: 'owner', emailAddress: alertEmail, useCommonAlertSchema: true }
    ]
  }
}

// t/4426 SO C1: the 10-13 incident (t/4176, OOM-kill) produced Reason_s=="Error" x16 — it never
// produced a ContainerBackOff/ImagePullBackOff burst. Backtested over 30d prod logs:
// BackOff/ImagePullBackOff alone never exceeds 3 events total (never fires); adding "Error" fires
// EXACTLY once, 17 events at 2026-10-13T10:10Z (the real incident), and nowhere else. Dropping
// StoppingContainer (t/4426's original fix, still correct — it's deploy churn, not a crash signal)
// without adding Error would have made this alert blind to the one incident it exists to catch.
//
// t/4426 SO C2: ContainerAppName_s is injected via replace() from prodContainerAppName, the single
// source of truth, instead of a second hardcoded "taxonomy-editor" literal — a future rename of
// the prod app can't silently blind this alert the way two independent literals could.
var restartLoopQuery = replace('''
  ContainerAppSystemLogs_CL
  | where ContainerAppName_s == "__APP_NAME__"
  | where Reason_s in ("ContainerBackOff", "ImagePullBackOff", "Error")
  | summarize RestartCount = count() by RevisionName_s
  | where RestartCount > 5
''', '__APP_NAME__', prodContainerAppName)

resource restartLoopAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-restart-loop'
  location: location
  tags: tags
  properties: {
    displayName: 'taxonomy-editor PROD — Restart Loop Detected'
    // t/4426: was unscoped (any app) and counted StoppingContainer, which every deploy emits —
    // 38h of data showed 12 prod StoppingContainer events (all deploy churn, 0 real backoffs)
    // plus staging canary/test-revision crash loops, both firing this as if they were prod.
    // Scoped to the prod app (see restartLoopQuery above) + Error added back (SO C1) + dropping
    // StoppingContainer leaves the real crash-loop signals: ContainerBackOff, ImagePullBackOff, Error.
    description: 'Fires when the PRODUCTION container revision crash-loops (ContainerBackOff/ImagePullBackOff/Error, e.g. OOM-kill) 5+ times in 10 minutes. Scoped to prod only — staging crash loops do not page this (t/4426).'
    severity: 1
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/1981 cost: PT5M -> PT15M (log-alert price is per rule by frequency; about 0.87 a month saved per rule). Detection delay is up to 15 minutes instead of 5.
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: restartLoopQuery
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── Image Pull Failure Alert ──
// Fires on any ImagePullBackOff event — severity 0 (critical) because this is
// a hard-down scenario (no app container starts). Added after the 2026-07-05
// outage where an expired GHCR PAT caused ImagePullBackOff on replica recycle.

resource imagePullFailureAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-image-pull-failure'
  location: location
  tags: tags
  properties: {
    displayName: 'Image Pull Failure (Critical)'
    description: 'Container image cannot be pulled. App is hard-down. Check GHCR package visibility and registry config.'
    severity: 0
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT5M'
    windowSize: 'PT10M'
    criteria: {
      allOf: [
        {
          // ACA's own diagnostic logs never emit the raw Kubernetes reason
          // string "ImagePullBackOff" — verified against the 2026-07-05 GHCR
          // PAT outage, which produced Reason_s "ContainerBackOff" /
          // "ContainerCrashing" with Log_s describing the pull failure.
          query: '''
            ContainerAppSystemLogs_CL
            | where Reason_s in ("ContainerBackOff", "ContainerCrashing")
            | where Log_s has "pull"
            | summarize Count = count() by RevisionName_s
            | where Count > 0
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── Stuck-replica cost alerts (t/266 option a, TL ruling t/264#3 / t/266#5) ──
// After a deploy, revisions were found holding a replica for hours with ZERO requests and no KEDA
// events (t/264#2, t/266#4: c21fd5d, 60570a8, bd493e9 ...), putting billed vCPU-h over the 48/day
// budget on 4 consecutive days (t/260#6). #4995 now retires the previous revision after a green soak;
// these alerts catch the stall itself, whatever its cause, for any revision (serving or not).
//
// Not metric alerts: traffic weight is not a metric dimension, and unsplit `Replicas` AVERAGES across
// revisions instead of summing (it read 24 replica-h on 11-07 against a true 48). Both rules use the
// server's own `event-loop` heartbeat, which every running replica logs every ~5-25s and an idle,
// scaled-to-zero replica does not.
//
// Replay against real logs (t/266, 2026-11-11), before #4995 went live:
//   - stuckRevisionQuery fired on 11 episodes in 8 days, each one a real stuck revision (0 requests);
//     0 firings since #4995 (~04Z 11-11); quiet in a normal deploy hour.
//   - replicaHoursQuery: 48.1 / 40.2 / 38.4 on 11-07 / 11-09 / 11-10 (fire), 19.9 on 11-04, 4.3 in 8h
//     after #4995 (quiet). One revision awake all day is 24, so > 30 means more than one.
var stuckRevisionQuery = replace('''
  ContainerAppConsoleLogs_CL
  | where ContainerAppName_s == "__APP_NAME__"
  | summarize AwakeMinutes = dcountif(bin(TimeGenerated, 1m), Log_s has "event-loop"), Requests = countif(Log_s has "requestId") by RevisionName_s
  | where AwakeMinutes >= 50 and Requests == 0
''', '__APP_NAME__', prodContainerAppName)

var replicaHoursQuery = replace('''
  ContainerAppConsoleLogs_CL
  | where ContainerAppName_s == "__APP_NAME__" and Log_s has "event-loop"
  | extend Replica = extract('"hostname":"([^"]+)"', 1, Log_s)
  | where isnotempty(Replica)
  | summarize Replicas = dcount(Replica) by bin(TimeGenerated, 5m)
  | summarize ReplicaHours = sum(Replicas) * 5.0 / 60.0
  | where ReplicaHours > 30
''', '__APP_NAME__', prodContainerAppName)

resource stuckRevisionAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-stuck-revision-replica'
  location: location
  tags: tags
  properties: {
    displayName: 'taxonomy-editor PROD — revision awake 1h with zero requests (stuck replica)'
    description: 'A prod revision logged its heartbeat in >= 50 of the last 60 minutes but served ZERO requests: an idle replica that never scaled to zero (t/264, t/266). Usually the 0%-traffic previous revision after a deploy. Check `az containerapp revision list -n taxonomy-editor -g ai-triad`; deactivate a stuck 0%-traffic revision, or roll back with operations/devops/Invoke-GatedRollback.ps1 if it is the serving one.'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT15M'
    windowSize: 'PT1H'
    // One page per episode, not one every 15 min while it lasts.
    autoMitigate: false
    muteActionsDuration: 'PT6H'
    criteria: {
      allOf: [
        {
          query: stuckRevisionQuery
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

resource replicaHoursAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-replica-hours-24h'
  location: location
  tags: tags
  properties: {
    displayName: 'taxonomy-editor PROD — over 30 replica-hours in 24h'
    description: 'Prod ran more than 30 replica-hours (about 45 billed vCPU-h at 1.5 vCPU) in the last 24h, summed across revisions from the heartbeat. One revision awake all day is 24, so this means more than one replica was up for a long time. Budget is 48 vCPU-h/day (t/260). Catches a stalled serving revision the stuck-revision alert can miss (t/264#3).'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT1H'
    windowSize: 'P1D'
    autoMitigate: false
    muteActionsDuration: 'PT12H'
    criteria: {
      allOf: [
        {
          query: replicaHoursQuery
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── GitHub API Alerts ──
// Alert rules for the GitHub API-first data layer.
// All use the same action group and Log Analytics workspace as the restart alert.

resource rateLimitWarning 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-github-rate-limit-warning'
  location: location
  tags: tags
  properties: {
    displayName: 'GitHub API Rate Limit Warning'
    description: 'Rate limit remaining below 1,000 within a 15-minute window. At 145 calls/hr typical, this indicates unusual consumption.'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/4248 cost: PT5M -> PT15M eval (log-alert price is per-rule by frequency).
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "github.api.rate_limit"
            | where Log_s contains "remaining"
            | extend remaining = toint(extract("remaining.:(\\d+)", 1, Log_s))
            | where remaining < 1000
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

resource rateLimitCritical 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-github-rate-limit-critical'
  location: location
  tags: tags
  properties: {
    displayName: 'GitHub API Rate Limit Critical'
    description: 'Rate limit below 500 or 429 response received. Polling disabled, serving from cache only.'
    severity: 1
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/4248 cost: PT1M -> PT5M eval (log-alert price is per-rule by frequency).
    // t/1981 cost: PT5M -> PT15M (log-alert price is per rule by frequency; about 0.87 a month saved per rule). Detection delay is up to 15 minutes instead of 5.
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "github.api.error" and Log_s contains "429"
              or (Log_s contains "github.api.rate_limit" and Log_s contains "degraded")
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

resource aadstsConfigErrorAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-aadsts-config-error'
  location: location
  tags: tags
  properties: {
    displayName: 'AADSTS Config Error (sev-1)'
    description: 'A config-class AADSTS error (bad/expired client secret, app not found, app disabled, reply-URL mismatch) in the Easy Auth sidecar logs within 10 minutes — e.g. the 2026-10-19 invalid-client-secret incident (t/4288). These codes are ops-caused, never user-caused, so this is sev-1. Split by ContainerAppName_s (t/4288 SO review, e/318 A1) so prod and staging page independently — a staging-only config error should not look like a prod sev-1, or vice versa.'
    severity: 1
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT10M'
    windowSize: 'PT10M'
    criteria: {
      allOf: [
        {
          // Config-class error_codes only (SO e/318 A1): 7000215 (invalid client secret),
          // 7000222 (expired secret), 700016 (app not found in tenant), 7000112 (app disabled),
          // 50011/500113 (reply URL mismatch). Deliberately narrower than the broad \d+ regex
          // below — these are the codes an operator caused and must act on immediately.
          query: '''
            ContainerAppConsoleLogs_CL
            | where ContainerName_s == "http-auth"
            | where Log_s matches regex @"AADSTS(7000215|7000222|700016|7000112|50011|500113)\b"
            | summarize Count = count() by ContainerAppName_s
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
          dimensions: [
            {
              name: 'ContainerAppName_s'
              operator: 'Include'
              values: [ '*' ]
            }
          ]
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

resource aadstsAnyErrorAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-aadsts-any-error'
  location: location
  tags: tags
  properties: {
    displayName: 'AADSTS Any Error (sev-3)'
    description: 'Any AADSTS error at all in the Easy Auth sidecar logs within 10 minutes, including user-caused codes (e.g. 50020 account issue, 65001 consent required, 50126 bad credentials). Sev-3 (not sev-1): these are routine and often user-side, not an operator page — kept as a broader backstop/trend signal. Split by ContainerAppName_s, same rationale as alert-aadsts-config-error.'
    severity: 3
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT10M'
    windowSize: 'PT10M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where ContainerName_s == "http-auth"
            | where Log_s matches regex @"AADSTS\d+"
            | summarize Count = count() by ContainerAppName_s
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
          dimensions: [
            {
              name: 'ContainerAppName_s'
              operator: 'Include'
              values: [ '*' ]
            }
          ]
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

resource apiErrorSpike 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-github-api-error-spike'
  location: location
  tags: tags
  properties: {
    displayName: 'GitHub API Error Spike'
    description: 'More than 15 GitHub API errors in 15 minutes (same rate as the former 5 in 5 min). May indicate GitHub outage or auth failure.'
    severity: 1
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/4248 cost: PT5M -> PT15M eval (log-alert price is per-rule by frequency).
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "github.api.error"
            | summarize ErrorCount = count()
            | where ErrorCount > 15
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

resource cacheDegraded 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-cache-degraded'
  location: location
  tags: tags
  properties: {
    displayName: 'Cache Hit Rate Degraded'
    description: 'Cache hit rate below 85% over 15 minutes. Indicates excessive cache misses — possible invalidation storm or cache corruption.'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/4248 cost: PT5M -> PT15M eval (log-alert price is per-rule by frequency).
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "cache.miss"
            | summarize Misses = count()
            | where Misses > 150
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

resource fallbackActive 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-fallback-active'
  location: location
  tags: tags
  properties: {
    displayName: 'Fallback Data Active'
    description: 'A replica logged storage.fallback in the last 15 minutes: the GitHub backend failed to initialise (no credentials, or initialize threw) and does not retry the way an ordinary outage start does. No fallback copy is served. Runbook: runbooks/github-outage.md.'
    severity: 1
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/4248 cost: PT5M -> PT15M eval (log-alert price is per-rule by frequency).
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "storage.fallback"
            | summarize FallbackCount = count()
            | where FallbackCount > 0
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── Topic availability: one rule for every non-default topic (D-161, t/2419, t/2178 criterion 5) ──
// Source: the `Topic readiness` lines topicReadinessReporter.ts writes (#7856): component 'topic-readiness', event
// topic_state (every 60 s and at boot, per non-default topic, per replica) plus the edge events topic_unready and
// topic_recovered; fields topic, state (ready|failed|validating), reason (closed code), attempts, unreadySeconds
// (only while not ready: seconds in the CURRENT outage, 0 during the 180 s boot grace). The rule never reads `detail`.
// MATCH-TOKEN IS A CONTRACT: component 'topic-readiness' and the event/state/unreadySeconds names; the reporter's
// own test pins them, since a renamed field would blind this rule without failing anything.
// Two conditions, one rule, fires when any row comes back; rows are per APP (prod and staging page independently,
// as the AADSTS rules do) and per TOPIC, never per line or per replica:
//   A unready: a topic_state/topic_unready line with state != ready and unreadySeconds >= 300 in the last 10 minutes,
//     from ANY replica (two replicas may disagree for a while; any one saying 'unready' for 5 minutes counts).
//   B silent: a topic that reported topic_state in the last 24 h but not in the last 10 minutes, while the SAME app
//     logged anything in the last 10 minutes (so a scaled-to-zero app, which logs nothing, does not fire). It sees a
//     dead reporter; it is blind to a topic that never reported (the reporter logs once at boot for every topic).
//     A topic REMOVED from the list keeps firing B for up to 24 h; that is expected and the runbook says so.
// It never reads /readyz and a down topic never fails a deploy (t/2178 criterion 5). Cost: D-161 priced one rule at
// $0.40/month (15-min evaluation) to $1.30 (5-min); 10 minutes is in between, and the billed amount is read back after
// a week. With no non-default topic the query returns nothing.
resource topicAvailability 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-topic-availability'
  location: location
  tags: tags
  properties: {
    displayName: 'Topic Unavailable (a non-default topic not ready 5+ min, or its reporter silent 10+ min)'
    description: 'A non-default topic reported not ready for 5 minutes or more (any replica), or stopped reporting for 10 minutes while its app is running. One rule for all topics (D-161). It does not affect the site readiness or a deploy.'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT10M'
    windowSize: 'P1D'
    criteria: {
      allOf: [
        {
          query: '''
            let appsRunning = ContainerAppConsoleLogs_CL
              | where TimeGenerated > ago(10m)
              | summarize by ContainerAppName_s;
            let lines = ContainerAppConsoleLogs_CL
              | where TimeGenerated > ago(24h)
              | where Log_s has "topic-readiness"
              | extend j = parse_json(Log_s)
              | where Log_s has "\"component\":\"topic-readiness\""
              | project TimeGenerated, ContainerAppName_s,
                  ev = tostring(j.event), topic = tostring(j.topic),
                  st = tostring(j.state), unready = toint(j.unreadySeconds);
            let unreadyTopics = lines
              | where TimeGenerated > ago(10m)
              | where ev in ("topic_state", "topic_unready") and st != "ready" and unready >= 300
              | summarize by ContainerAppName_s, topic
              | extend Condition = "unready";
            let silentTopics = lines
              | where ev == "topic_state"
              | summarize LastReport = max(TimeGenerated) by ContainerAppName_s, topic
              | where LastReport < ago(10m)
              | join kind=inner appsRunning on ContainerAppName_s
              | project ContainerAppName_s, topic
              | extend Condition = "silent";
            union unreadyTopics, silentTopics
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── Arm-2 Worker-Queue Saturation Alert (t/3372; trigger for the K=2/Dedicated migration, t/3211) ──
// Fires on SUSTAINED novel-embed load-shed: the K-slot embedding pool rejected enqueues past its
// dynamic MAX_QUEUE_DEPTH×liveSlotCount cap (16 at K=1). Sustained sheds = organic demand crossed the
// ~20 texts/s bar the single worker can serve → the "add a worker / do the Dedicated-profile migration
// → K=2" trigger (t/3211; ServerAPI then verifies ≈2× throughput + flat main-loop delay). Consumption-
// compatible — a monitoring resource, no SKU/cost change.
//
// MATCH-TOKEN IS A CONTRACT: "embeddings worker-pool shed" is the clean STDOUT token (component:'api',
// subsystem:'ai-backends'; t/3373) emitted on a genuine worker-pool queue-shed (the 503; carries
// queueDepth/cap/liveSlots). Do NOT match the pool's flight-recorder-only "queue full" WARN — it never
// reaches stdout/Log_s, so a KQL match silently NEVER fires (the t/3110/t/3308 sink trap). This is the
// "already shedding" signal; the PRE-shed early-warning (the ticket's REAL trigger — fire before users
// feel the shed) is the sibling alert-worker-queue-nearcap below. >5 sheds / 15 min = sustained, not a burst.
resource workerQueueSaturation 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-worker-queue-saturation'
  location: location
  tags: tags
  properties: {
    displayName: 'Embedding Worker Queue Saturation (K=2 migration trigger)'
    description: 'The K-slot embedding worker pool load-shed (503) past its queue cap repeatedly over 15 minutes — sustained novel-embed demand exceeding single-worker capacity. Trigger to evaluate the Dedicated-profile migration to K=2 (t/3211/t/3372). Paired with alert-worker-queue-nearcap (the pre-shed early-warning).'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/4248 cost: PT5M -> PT15M eval (log-alert price is per-rule by frequency).
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "embeddings worker-pool shed"
            | summarize Sheds = count()
            | where Sheds > 5
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── Arm-2 Worker-Queue NEAR-CAP early-warning (t/3372/t/3373; the REAL t/3211 K=2 trigger) ──
// Fires BEFORE users feel the 503 (the ticket's real intent). ServerAPI's pool emits the stdout token
// when queue depth is SUSTAINED ≥75% of the dynamic MAX_QUEUE_DEPTH×liveSlotCount cap (t/3373); a paired
// "…recovered" INFO clears. Consumption-compatible (a monitoring resource, no SKU/cost change).
//
// MATCH-TOKEN IS A CONTRACT: "embeddings worker-pool queue depth high" (component:'api',
// subsystem:'embed-queue'; t/3373) — the near-cap gauge. Lower/sooner than the shed alert; on fire,
// evaluate the Dedicated-profile migration → K=2 while there's still headroom. >2 hits / 15 min.
resource workerQueueNearCap 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-worker-queue-nearcap'
  location: location
  tags: tags
  properties: {
    displayName: 'Embedding Worker Queue Near Cap (pre-shed K=2 early-warning)'
    description: 'The K-slot embedding worker pool queue was sustained near its dynamic cap (>=75%) repeatedly over 15 minutes — pre-shed early warning that novel-embed demand is approaching single-worker capacity. Fires BEFORE the 503 load-shed; the real trigger to evaluate the Dedicated-profile migration to K=2 (t/3211/t/3372/t/3373).'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/4248 cost: PT5M -> PT15M eval (log-alert price is per-rule by frequency).
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "embeddings worker-pool queue depth high"
            | summarize NearCap = count()
            | where NearCap > 2
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── G8b Grounding-Sweep Stall Alert (t/3279) ──
// Detects the failed-inline-then-cold edge: a G8a inline reconcile FAILED (emitting the stdout
// `log.server.warn 'inline grounding reconcile failed'` from groundingReconcileHook.ts → Log_s;
// condition 1 pre-verified) AND no `Grounding sweep complete` drained the backlog within N hours.
// Scoped to the REAL edge, NOT bare sweep-absence — under minReplicas=0, no-sweep-while-cold is
// benign (cold ⇒ no writes ⇒ no failures ⇒ correctly silent). Grace period: only failures OLDER
// than N are considered (a fresh failure's sweep may still come — TL GV t/3279#2, cond. 2).
// Correlation logic mirrors operations/devops/Get-SweepStallVerdict.ps1 (both arms unit-proven);
// the KQL is validated against real prod Log_s for ≥1 cycle before it's trusted (real-env-first).
//
// N = 2h (cond. 4): MUST exceed the 15-min sweep cadence with margin so one benign cold gap +
// container-warmth jitter can't trip it. windowSize 6h covers a failure + its 2h window + slack.
resource sweepStallAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-grounding-sweep-stall'
  location: location
  tags: tags
  properties: {
    displayName: 'G8b Grounding Sweep Stalled (failed inline reconcile un-swept > N)'
    description: 'A G8a inline grounding reconcile FAILED and no G8b sweep drained the backlog within N hours — grounding may be silently stale (the failed-inline-then-cold edge, t/3279).'
    severity: 2
    // DISABLED (t/4298). CORRECTED rationale (SO review, e/326#2 — my first version was wrong):
    // this query reads ContainerAppConsoleLogs_CL exclusively (Azure-only), so it only ever
    // covered the hosted (github-api profile) sweep. That sweep is unconditionally refused on
    // hosted (t/3333 guard), so the query's "no sweep complete within N hours of the failure"
    // condition can NEVER be satisfied there — meaning this does NOT "never fire": it fires on
    // EVERY inline-reconcile-failure log line on hosted, unconditionally. That's not a "sweep
    // stalled" signal (there's never a backstop to have stalled); it's a relabeled, always-firing
    // copy of "an inline failure happened," which is misleading under this alert's name/severity.
    // Disabling it is still correct, but for THIS reason, not the originally-stated one.
    // Re-enable only if hosted grounding via a CI-committed sweep (t/3333 Option A) lands.
    enabled: false
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT30M'
    windowSize: 'PT6H'
    criteria: {
      allOf: [
        {
          // Rows = inline-reconcile failures older than N with NO sweep-complete in [failTime, failTime+N].
          // k=1 cross-join is cheap: both markers are rare. Fire iff any such stale failure exists.
          query: '''
            let N = 2h;
            let sweeps = ContainerAppConsoleLogs_CL
              | where TimeGenerated > ago(6h)
              | where Log_s has "Grounding sweep complete"
              | project sweepTime = TimeGenerated, k = 1;
            ContainerAppConsoleLogs_CL
            | where TimeGenerated > ago(6h)
            | where Log_s has "inline grounding reconcile failed"
            | where TimeGenerated < ago(N)
            | project failTime = TimeGenerated, k = 1
            | join kind=leftouter (sweeps) on k
            | summarize sweptInWindow = countif(sweepTime >= failTime and sweepTime <= failTime + N) by failTime
            | where sweptInWindow == 0
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// Paid Gemini fallback overflow (t/3110). The anon key pool is free-primary +
// single paid key as overflow-only fallback (t/3111); the default path is free,
// so paid-fallback usage should be ~0. Any sustained nonzero is a real operational
// signal that the free pool is under-provisioned or throttling — NOT steady-state
// cost. 60-min window distinguishes sustained overflow from a lone transient.
//
// MATCH-TOKEN IS A CONTRACT: the substring "Paid fallback succeeded" below is a
// shared marker that EVERY paid-fallback success emitter must include verbatim, or
// its overflow goes unmonitored. Emitters today: routes/ai.ts:187 (generate) ✓ and
// routes/ai.ts:232 (generate+search) — the search path must carry the same marker
// (t/3110 GV coverage-gap fix, ServerAPI). A mirror of this comment lives at each
// emitter. Change the token in one place → change it in all, or this alert silently
// misses the overflow it exists to catch (the t/3165 debate-search second front).
resource paidFallbackOverflow 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-paid-fallback-overflow'
  location: location
  tags: tags
  properties: {
    displayName: 'Paid Gemini Fallback Overflow'
    description: 'The paid Gemini fallback key served a request (expected ~0 on the free-primary path). Sustained hits mean the free key pool is under-provisioned or throttling into billable overflow — consider adding a free key.'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT15M'
    windowSize: 'PT1H'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "Paid fallback succeeded"
            | summarize PaidFallbacks = count()
            | where PaidFallbacks > 0
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// Free-pool headroom early-warning (t/4485 item 4 / t/4677 AC5). The free-pool budget gate
// (freePoolBudgetGate.ts) WARNs once per UTC day, per process, the first time either the calls
// or token usage crosses 80% of its daily cap — before admission is actually refused. This alert
// is what makes that WARN visible instead of a log line nobody watches.
//
// MATCH-TOKEN IS A CONTRACT: the literal "FREE-POOL-HEADROOM pct=80" (freePoolBudgetGate.ts:183)
// — change that message, change it here too, or the headroom crossing goes unmonitored.
//
// Split by ContainerAppName_s (t/4288 precedent, same pattern as alert-aadsts-config-error) so
// prod and staging page independently — the free-pool pool is shared across both apps, so a
// staging-only low-cap test crossing (t/4677 AC4) must not look like a prod sev-2.
resource freePoolHeadroom 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-free-pool-headroom'
  location: location
  tags: tags
  properties: {
    displayName: 'Free Pool Budget Headroom (80% of daily cap)'
    description: 'The free-tier Gemini pool crossed 80% of its daily calls or token cap (t/4485). Early warning before admission is refused at 100% — consider the paid fallback or raising the pool. Split by ContainerAppName_s (t/4288) so prod and staging page independently.'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "FREE-POOL-HEADROOM pct=80"
            | summarize Warnings = count() by ContainerAppName_s
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
          dimensions: [
            {
              name: 'ContainerAppName_s'
              operator: 'Include'
              values: [ '*' ]
            }
          ]
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// Data-root boot validation WARN (t/3308 — observability backstop for the t/3296 warn-only default).
// server.ts validates taxonomy/ + dictionary/ are present & non-empty at boot via the ACTIVE backend.
// When DATA_ROOT_VALIDATION_ENFORCE is unset (default) a failed validation is WARN-only and the
// container KEEPS SERVING — empty panels with just a log line nobody watches. This alert is what makes
// warn-only safe: it fires on that WARN so a misprovisioned data root is never silent (the t/3110 trap,
// one layer up). Especially load-bearing until DATA_ROOT_VALIDATION_ENFORCE=1 lands in prod (t/3305) —
// until then this is the ONLY signal a prod revision is serving empty. Still useful for staging + any
// un-flagged env after ENFORCE lands (ENFORCE crash-loops visibly; this keeps catching the WARN).
//
// MATCH-TOKEN IS A CONTRACT: the substring "Data root validation failed at boot" is emitted by
// server.ts:1314 (ENFORCE → refuse-to-start error) and :1317 (WARN-only) — matching the shared prefix
// catches BOTH paths (a superset: any misprovisioned boot). Change that message prefix in server.ts →
// change it here, or a misprovisioned boot goes unmonitored (the paid-fallback-overflow lesson, t/3110).
// t/3009 (D-253 b: no new rule): this rule also carries the two "user files deleted without a user asking" checks, because it is 15 min over 1 h with
// NO mute. Each row names the check that fired and the first thing to do. A union leg with no hit returns no row, so each check fires on its own.
//   delete-intent: the app's own line, written by taxonomy-editor/src/server/storage/deleteIntent.ts. MATCH-TOKENS ARE A CONTRACT: component
//                  'user-file-delete', field 'intent', and the intent names in that file. A new maintenance name there must be added here. The component is
//                  matched as RAW TEXT: the line carries "component" twice (the storage child's first) and parse_json reads only the first (t/2419).
//   app delete count: job records, run records and slots under users/ are routine app deletes, so the count of 10 leaves those folders out.
//   storage:       StorageBlobLogs, so it also sees deletes that bypass the app's backend. Lifecycle expiry is left out only when BOTH its sign-in type
//                  and its user agent match. The app is told from anyone else by the two apps' managed identities.
// isfuzzy: a missing table drops that leg instead of stopping the boot check.
resource alertProdApp 'Microsoft.App/containerApps@2024-03-01' existing = {
  name: prodContainerAppName
}
resource alertStagingApp 'Microsoft.App/containerApps@2024-03-01' existing = {
  name: '${prodContainerAppName}-staging'
}

var userFileDeleteQuery = '''
  let appIds = dynamic(["__PROD_APP_ID__", "__STAGING_APP_ID__"]);
  let appDeletes = () {
    StorageBlobLogs
    | where OperationName == "DeleteBlob" and StatusCode startswith "2" and tostring(ObjectKey) contains "/users/"
    | where not(AuthenticationType == "TrustedAccessSas" and UserAgentHeader contains "ObjectLifeCycle")
  };
  union isfuzzy=true
    (ContainerAppConsoleLogs_CL
      | where Log_s contains "Data root validation failed at boot"
      | summarize Hits = count()
      | extend Check = "data root failed validation at boot", FirstAction = "Panels may be empty. Check data-root provisioning for the revision."),
    (ContainerAppConsoleLogs_CL
      | where Log_s has '"component":"user-file-delete"'
      | extend j = parse_json(Log_s)
      | where tostring(j.intent) !in ("user-delete", "maintenance:anon-expiry", "maintenance:job-records", "maintenance:index-cleanup")
      | summarize Hits = count() by App = ContainerAppName_s, Source = tostring(j.source), Kind = tostring(j.kind)
      | extend Check = "user file deleted with no user intent", FirstAction = "Treat as data loss: find the code named in Source. Soft delete keeps the file 30 days."),
    (appDeletes()
      | where RequesterObjectId in (appIds)
      | where not(tostring(ObjectKey) matches regex "/(brief-export-jobs|inquiry-jobs|oped-runs|slots)/")
      | summarize Hits = count() by App = AccountName
      | where Hits > 10
      | extend Check = "more than 10 app deletes of user files in an hour", FirstAction = "Compare with the app's user file delete log lines. Soft delete keeps files 30 days."),
    (appDeletes()
      | where RequesterObjectId !in (appIds)
      | summarize Hits = count() by App = AccountName, Source = strcat(AuthenticationType, " ", RequesterObjectId)
      | extend Check = "user file deleted by someone other than the app", FirstAction = "Identify the caller in Source and whether the delete was approved. Soft delete keeps the file 30 days.")
  | where Hits > 0
'''

resource dataRootBootWarn 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-data-root-boot-warn'
  location: location
  tags: tags
  properties: {
    displayName: 'Data root failed at boot, or user files deleted without a user asking'
    description: 'Three causes; the Check column says which. (1) The server failed to validate the data root at boot and, in warn-only mode, kept serving: panels may be empty. (2) The app deleted a user file with no user intent. (3) Storage logs show more than 10 app deletes of user files in an hour, or a delete by anyone else (lifecycle expiry excluded). For 2 and 3, treat it as data loss first: soft delete keeps a file 30 days (t/2970).'
    severity: 1
    enabled: true
    // Stateless, on purpose (Second Opinion, #8416): a fired alert left open would hide the next hit, so a lingering boot warning or one harmless delete
    // could mask real data loss. A hit can email on each evaluation while it is inside the 1 h window.
    autoMitigate: false
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT15M'
    windowSize: 'PT1H'
    criteria: {
      allOf: [
        {
          query: replace(replace(userFileDeleteQuery, '__PROD_APP_ID__', alertProdApp.identity.principalId), '__STAGING_APP_ID__', alertStagingApp.identity.principalId)
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── Anonymous caller reached a sensitive route (t/985, from t/589 / t/579) ──
// Source: the `sensitive_route` line sensitiveRouteLog.ts writes when a request on /api/admin,
// /api/flight-recorder, /api/analytics or /api/calibration ends (route PATTERN, method, caller_class, status).
// Fires on any prod request from an anonymous caller that got a 2xx, except the routes anonymous callers are meant to reach
// (SO, p/252#147): POST analytics/event, admin/errors, admin/telemetry, flight-recorder/dump (upload), and the
// per-visitor GET of download-merged/:dumpId (a user's own dump). POST admin/feedback is NOT excepted: it is not in
// ANON_SAFE_POST_PATHS (accessControl.ts), so an anonymous 2xx there would be a mistaken opening (SO and Security on #5801).
// Prod only: staging is a test target.
// MATCH-TOKENS ARE A CONTRACT: the field names event/route/method/caller_class/status and the value `sensitive_route` come from
// sensitiveRouteLog.ts; the exceptions mirror ANON_SAFE_POST_PATHS in accessControl.ts and the download-merged entry in
// anonGetAllowlist.ts. Change either side -> change the other, or the alert goes silent or noisy.
// Security (p/93) owns what counts as an alarm; severity and the exceptions are theirs to change.
resource anonSensitiveRoute 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-anon-sensitive-route'
  location: location
  tags: tags
  properties: {
    displayName: 'Anonymous Caller Reached a Sensitive Route (2xx)'
    description: 'An anonymous caller got a 2xx from a route under /api/admin, /api/flight-recorder, /api/analytics or /api/calibration on prod, outside the routes anonymous callers may use. The t/579 exposure ran for months unseen. Read the sensitive_route lines (route, method, status) in Log Analytics; no caller identity is logged beyond the class.'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT5M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where ContainerAppName_s == "taxonomy-editor"
            | where Log_s contains "\"event\":\"sensitive_route\""
            | extend j = parse_json(Log_s)
            | where tostring(j.caller_class) == "anonymous"
            | where toint(j.status) between (200 .. 299)
            | extend route = tostring(j.route), method = tostring(j.method)
            | where not (method == "POST" and route in ("/api/analytics/event", "/api/admin/errors", "/api/admin/telemetry", "/api/flight-recorder/dump"))
            | where not (method == "GET" and route == "/api/flight-recorder/download-merged/:dumpId")
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

resource branchDivergence 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-branch-divergence'
  location: location
  tags: tags
  properties: {
    displayName: 'Session Branch Divergence'
    description: 'A session branch is more than 10 commits behind main. User may encounter merge conflicts.'
    severity: 3
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "branch.divergence"
            | where Log_s contains "behind_by"
            | extend behind = toint(extract("behind_by.:(\\d+)", 1, Log_s))
            | where behind > 10
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── Staging ContainerBackOff Alert (t/2659) ──
// Fires within ~5 min (PT5M eval since t/4248) on any ContainerBackOff or ContainerCrashing event on
// taxonomy-editor-staging. Staging-specific so it can be distinguished from
// the generic restartLoopAlert (all apps, 5+ threshold, 5-min eval).
// Historical proof: staging-151d3e7 incident produced ContainerBackOff rows
// in LA at 2026-08-15T00:13-00:23; query returned matching rows on a P7D
// look-back (verified 2026-08-15). ContainerBackOff is the correct Reason_s —
// ACA never emits the raw Kubernetes string "ImagePullBackOff" (see imagePullFailureAlert).

resource stagingBackoffAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-staging-container-backoff'
  location: location
  tags: tags
  properties: {
    displayName: 'taxonomy-editor-staging — ContainerBackOff'
    description: 'Staging container entered a restart loop. No direct user impact; investigate before next isolation deploy. (t/2659)'
    severity: 1
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/4248 cost: PT1M -> PT5M eval (log-alert price is per-rule by frequency).
    // t/1981 cost: PT5M -> PT15M (log-alert price is per rule by frequency; about 0.87 a month saved per rule). Detection delay is up to 15 minutes instead of 5.
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppSystemLogs_CL
            | where ContainerAppName_s == "taxonomy-editor-staging"
            | where Reason_s in ("ContainerBackOff", "ContainerCrashing")
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── Prod ContainerBackOff Alert (t/2659 — severity 0, direct user impact) ──
// Same query as staging alert but scoped to taxonomy-editor (prod).
// Severity 0 (Critical) because a prod restart loop means users cannot load the app.
// Complements the generic restartLoopAlert (all apps, 5-restart threshold)
// with no restart-count threshold (PT5M eval since t/4248; was per-minute).

resource prodBackoffAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-prod-container-backoff'
  location: location
  tags: tags
  properties: {
    displayName: 'taxonomy-editor PROD — ContainerBackOff (Critical)'
    description: 'Production container entered a restart loop — direct user impact. Investigate immediately. (t/2659)'
    severity: 0
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/4248 cost: PT1M -> PT5M eval (log-alert price is per-rule by frequency).
    evaluationFrequency: 'PT5M'
    windowSize: 'PT5M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppSystemLogs_CL
            | where ContainerAppName_s == "taxonomy-editor"
            | where Reason_s in ("ContainerBackOff", "ContainerCrashing")
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// ── Ingress 5xx Observability Alerts (t/3167) ──
// Root cause: ACA ingress fabricates empty-body 5xx when Node event loop is starved
// (no server-side record — only the client sees it). ACA exposes no per-request Envoy
// access log, so we can't grep upstream_response_time directly (platform limitation).
//
// Two-arm detection:
//   PRIMARY  — event-loop-lag WARN (server-side, fires BEFORE ingress fabricates the 5xx)
//   BACKSTOP — ACA Requests/5xx metric rate (advisory; whether it counts envoy-fabricated
//              5xx unverified — deferred to natural repro or controlled synthetic)
//
// Diagnosis: AppInsights `requests` absent + client log present → envoy-fabricated.
// See operational-commands.md for the KQL cross-reference runbook.

// t/4426 SO C2: injected via replace() from prodContainerAppName — see restartLoopQuery's comment.
var eventLoopBlockedQuery = replace('''
  ContainerAppConsoleLogs_CL
  | where ContainerAppName_s == "__APP_NAME__"
  | where Log_s has "event loop blocked"
''', '__APP_NAME__', prodContainerAppName)

resource eventLoopLagAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-event-loop-blocked'
  location: location
  tags: tags
  properties: {
    displayName: 'taxonomy-editor PROD — Event Loop Blocked (>1s starvation) — t/3167'
    description: '''Node.js event loop blocked >1s on the PRODUCTION app — leading indicator of ingress-fabricated 5xx under load (t/3165 pattern).
Signal: Pino WARN "event loop blocked" fires ONLY on blocks >EVENT_LOOP_LAG_WARN_MS (1000ms); routine 5s gauges say "event-loop max…" without "blocked" and do not trip this.
Structured fields: component="event-loop", level=warn(40). Primary detector for t/3167.
t/4426: scoped to the prod app (see eventLoopBlockedQuery above) — unscoped, 200/202 matching lines
in a 38h window came from staging (load-test/canary traffic), so this paged on staging noise. (t/3167, t/4426)'''
    severity: 1
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // t/4248 cost: PT1M -> PT5M eval (log-alert price is per-rule by frequency).
    // t/1981 cost: PT5M -> PT15M (log-alert price is per rule by frequency; about 0.87 a month saved per rule). Detection delay is up to 15 minutes instead of 5.
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          query: eventLoopBlockedQuery
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

resource ingressFiveXxBackstopAlert 'Microsoft.Insights/metricAlerts@2018-03-01' = {
  // Metric alerts must use 'global' location regardless of resource region.
  name: 'alert-ingress-5xx-backstop'
  location: 'global'
  tags: tags
  properties: {
    description: '''Advisory backstop: ACA Requests metric >2 5xx in 5 min → possible ingress-fabricated 500 or app error burst.
Threshold 2/5min: incident window (t/3165, 07:14–07:15 UTC) showed 3–4 5xx; normal baseline outside incident is 0–1/5min.
NOT load-bearing: whether this metric counts envoy-fabricated 5xx (Node-never-ran) is unverified — deferred to natural repro.
Primary detector is eventLoopLagAlert. (t/3167)'''
    severity: 2
    enabled: true
    scopes: [ prodContainerAppId ]
    evaluationFrequency: 'PT1M'
    windowSize: 'PT5M'
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [
        {
          name: '5xx-rate'
          criterionType: 'StaticThresholdCriterion'
          metricName: 'Requests'
          metricNamespace: 'Microsoft.App/containerApps'
          dimensions: [
            {
              name: 'statusCodeCategory'
              operator: 'Include'
              values: [ '5xx' ]
            }
          ]
          operator: 'GreaterThan'
          threshold: 2
          timeAggregation: 'Total'
        }
      ]
    }
    actions: [
      { actionGroupId: restartAlertActionGroup.id }
    ]
  }
}

// ── GitHub API Refusal + Circuit-Open Alerts (t/4202) ──
// t/4198 investigation: GitHub's 403 ("secondary rate limit" / abuse detection) is a
// distinct refusal class from the 429 above, and until githubRestClient.ts's t/4202
// change, its headers (Retry-After, x-ratelimit-*) were never captured at all — the
// request just fell through to the generic failure path. Logged as 'github.api.refused'
// so this alert can target that specific refusal class without conflating it with
// ordinary 429s (already covered by rateLimitWarning/rateLimitCritical above).

resource githubRefusalAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-github-api-refused'
  location: location
  tags: tags
  properties: {
    displayName: 'GitHub API Refused (403 secondary rate limit / abuse detection)'
    description: 'GitHub returned 403 (not 429) — secondary rate limit or abuse detection, a distinct refusal class from the primary rate limit. (t/4202)'
    severity: 2
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // SO C4 (optional cost margin, applied): PT5M -> PT15M. windowSize matches so the
    // 15-min eval gap has no blind spot between checks.
    evaluationFrequency: 'PT15M'
    windowSize: 'PT15M'
    criteria: {
      allOf: [
        {
          // Matches logGithubRefusal()'s Pino message (githubRestClient.ts, t/4202) —
          // NOT the FlightRecorder event type string, which never reaches console
          // output (FlightRecorder.record() only writes an in-memory ring buffer).
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "github-api-refused-403"
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}

// Circuit breaker opening means every GitHub call is being short-circuited (serving
// from cache only, t/4179). Matches "circuit-breaker-open" — the cause string
// githubAPIBackend.ts's listDirectory already emits via log.server.warn whenever it's
// blocked by the open circuit (NOT githubRestClient.ts's FlightRecorder event, which
// never reaches console output — confirmed 0 hits during the 10-13 outage, vs this
// string's 31,747 hits in the same window). Red-armed (t/4202, Lead review):
//   10-13 09:55-10:30Z (outage window): 31,747 hits
//   10-14 09:55-10:30Z (clean window):       0 hits

resource circuitOpenAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = {
  name: 'alert-github-circuit-open'
  location: location
  tags: tags
  properties: {
    displayName: 'GitHub API Circuit Breaker Open'
    description: 'The GitHub API circuit breaker opened — all calls are being short-circuited, serving from cache only. (t/4202)'
    severity: 1
    enabled: true
    scopes: [ logAnalyticsWorkspaceId ]
    // Kept at PT5M by t/4248 SO C1 (e/306#3): since #3266 an open circuit fails hosted saves
    // closed (503), so this is a user-facing outage signal. Do not slow it for cost (~$1/mo).
    evaluationFrequency: 'PT5M'
    windowSize: 'PT5M'
    criteria: {
      allOf: [
        {
          query: '''
            ContainerAppConsoleLogs_CL
            | where Log_s contains "circuit-breaker-open"
          '''
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
        }
      ]
    }
    actions: {
      actionGroups: [ restartAlertActionGroup.id ]
    }
  }
}
