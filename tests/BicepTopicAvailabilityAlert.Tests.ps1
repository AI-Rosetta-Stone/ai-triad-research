# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2419 (D-161, t/2178 criterion 5): ONE scheduled-query rule for every non-default topic, in infra-monitoring.bicep, on the
# existing action group. It reads the lines topicReadinessReporter.ts writes (#7856). A renamed field there would blind the
# rule without failing anything, so this test pins the rule's side of the contract against the reporter's own source, and
# pins the rule's shape (two conditions, per app and per topic, 10-minute evaluation, no `detail`, a running-app guard for B).
# Static parse of the bicep text, same pattern as ProdOnlyLogAlerts.Tests.ps1. It does NOT run the KQL: the first-fire test
# on staging (A and B) is the proof the query works.

BeforeAll {
    $script:Root = Split-Path $PSScriptRoot -Parent
    $script:Bicep = Get-Content -LiteralPath (Join-Path $script:Root 'deploy' 'azure' 'infra-monitoring.bicep') -Raw
    $m = [regex]::Match($script:Bicep, "(?s)resource topicAvailability 'Microsoft\.Insights/scheduledQueryRules@[^']+' = \{(?<body>.*?)\r?\n\}\r?\n")
    $script:Rule = $m.Groups['body'].Value
    $q = [regex]::Match($script:Rule, "(?s)query: '''(?<q>.*?)'''")
    $script:Query = $q.Groups['q'].Value
    $script:Reporter = Get-Content -LiteralPath (Join-Path $script:Root 'taxonomy-editor' 'src' 'server' 'topicReadinessReporter.ts') -Raw
}

Describe 'alert-topic-availability (t/2419, D-161)' {
    It 'exists once, named alert-topic-availability, and resolves a query' {
        $script:Rule | Should -Not -BeNullOrEmpty
        $script:Query | Should -Not -BeNullOrEmpty
        ([regex]::Matches($script:Bicep, "name: 'alert-topic-availability'")).Count | Should -Be 1
    }

    It 'is enabled, on the Log Analytics workspace and the existing restart action group, evaluated every 10 minutes' {
        $script:Rule | Should -Match "enabled: true"
        $script:Rule | Should -Match 'scopes: \[ logAnalyticsWorkspaceId \]'
        $script:Rule | Should -Match "evaluationFrequency: 'PT10M'"
        $script:Rule | Should -Match 'actionGroups: \[ restartAlertActionGroup\.id \]'
    }

    It 'covers the 24 h the silent condition needs, and the unready condition only the last 10 minutes' {
        $script:Rule | Should -Match "windowSize: 'P1D'"
        $script:Query | Should -Match 'TimeGenerated > ago\(24h\)'
        $script:Query | Should -Match 'TimeGenerated > ago\(10m\)'
    }

    It 'filters on the reporter component by text (the log line carries a duplicate component key and parse_json keeps the first, t/2419) and reads only the pinned fields, never detail' {
        $script:Query | Should -Match ([regex]::Escape('| where Log_s has "\"component\":\"topic-readiness\""'))
        $script:Query | Should -Not -Match 'j\.component'
        foreach ($f in 'event', 'topic', 'state', 'unreadySeconds') { $script:Query | Should -Match "j\.$f\b" }
        $script:Query | Should -Not -Match 'detail'
    }

    It 'condition A: not ready for 300 s or more, from the periodic and the edge line, counted per app and topic (not per line or replica)' {
        $script:Query | Should -Match 'ev in \("topic_state", "topic_unready"\)'
        $script:Query | Should -Match 'st != "ready"'
        $script:Query | Should -Match 'unready >= 300'
        $script:Query | Should -Match 'summarize by ContainerAppName_s, topic'
    }

    It 'condition B: a topic reporting in the last 24 h but not in the last 10 minutes, only while the same app logs (a scaled-to-zero app must not fire)' {
        $script:Query | Should -Match 'ev == "topic_state"'
        $script:Query | Should -Match 'LastReport = max\(TimeGenerated\) by ContainerAppName_s, topic'
        $script:Query | Should -Match 'LastReport < ago\(10m\)'
        $script:Query | Should -Match 'join kind=inner appsRunning on ContainerAppName_s'
        $script:Query | Should -Match 'let appsRunning = ContainerAppConsoleLogs_CL\s+\| where TimeGenerated > ago\(10m\)'
    }

    It 'unions both conditions and fires on any row' {
        $script:Query | Should -Match 'union unreadyTopics, silentTopics'
        $script:Rule | Should -Match "operator: 'GreaterThan'"
        $script:Rule | Should -Match 'threshold: 0'
    }

    It 'matches the reporter source: component, events, states and the unreadySeconds field the rule reads' {
        $script:Reporter | Should -Match "REPORTER_COMPONENT = 'topic-readiness'"
        $script:Reporter | Should -Match "REPORT_EVENTS = \['topic_state', 'topic_unready', 'topic_recovered'\]"
        $script:Reporter | Should -Match 'unreadySeconds\?: number'
        foreach ($s in 'ready', 'failed', 'validating') { $script:Reporter | Should -Match "'$s'" }
    }
}
