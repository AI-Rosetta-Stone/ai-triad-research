# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/838 (PI decision 2026-11-30, t/838#11; Security's proposal t/838#3): lifecycle rules that expire NON-CURRENT blob versions.
# They delete data, so what each rule can reach is pinned here by a static parse of the real main.bicep:
# the exact prefix set per environment and age, versions only (never a current blob), environment separation,
# and that the rules are appended after the existing ones (so existing rule positions don't move).

BeforeAll {
    $script:Bicep = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw

    function Get-ParamDefault([string]$Name, [string]$Text = $script:Bicep) {
        $m = [regex]::Match($Text, "(?m)^param $Name \w+ = (.+?)\s*$")
        if (-not $m.Success) { throw "param $Name not found in main.bicep" }
        $m.Groups[1].Value
    }

    # Every versionRetentionRules('<env>', <days>, [ ... ]) call, as env/days/prefixes.
    function Get-RetentionCalls([string]$Text = $script:Bicep) {
        foreach ($m in [regex]::Matches($Text, "(?s)versionRetentionRules\('(\w+)', (\d+), \[(.*?)\]\)")) {
            [pscustomobject]@{
                Env      = $m.Groups[1].Value
                Days     = [int]$m.Groups[2].Value
                Prefixes = @([regex]::Matches($m.Groups[3].Value, "'([^']*)'") | ForEach-Object { $_.Groups[1].Value })
            }
        }
    }

    # Problems with one call, as reasons. Empty means it is confined to its environment and to whole, slash-terminated prefixes.
    function Get-CallProblems($Call) {
        $problems = @()
        foreach ($p in $Call.Prefixes) {
            if (-not $p.EndsWith('/')) { $problems += "prefix without trailing slash: '$p'" }
            if ($p -notmatch '^[a-z0-9-]+/([a-z0-9_-]+/)?$') { $problems += "not <container>/ or <container>/<prefix>/ : '$p'" }
            if ($Call.Env -eq 'staging' -and -not $p.StartsWith('staging-')) { $problems += "staging rule reaches a prod container: '$p'" }
            if ($Call.Env -eq 'prod' -and $p.StartsWith('staging-')) { $problems += "prod rule reaches a staging container: '$p'" }
            if ($p -match '^(staging-)?user-content/$') { $problems += "whole user-content container: '$p'" }
        }
        $problems
    }

    $script:Expected = @{
        'prod/30'    = @('user-content/users/', 'community/', 'brief-exports/', 'user-content/support-cases/', 'user-content/preferences/')
        'prod/7'     = @('user-content/_system/', 'user-content/public/', 'user-content/mnt/', 'user-content/admin/')
        'prod/90'    = @('analytics/')
        'staging/30' = @('staging-user-content/users/', 'staging-community/', 'staging-brief-exports/', 'staging-user-content/support-cases/', 'staging-user-content/preferences/')
        'staging/7'  = @('staging-user-content/_system/', 'staging-user-content/public/', 'staging-user-content/mnt/', 'staging-user-content/admin/')
        'staging/90' = @('staging-analytics/')
    }
    $script:FuncBody = [regex]::Match($script:Bicep, "(?s)func versionRetentionRules\(.*?\n\]").Value
}

Describe 'non-current version retention rules (t/838)' {

    It 'staging is armed; prod is behind its own flag (arming prod is the PI-approved, reviewed step)' {
        Get-ParamDefault 'versionRetentionStagingEnabled' | Should -Be 'true'
        Get-ParamDefault 'versionRetentionProdEnabled' | Should -BeIn @('true', 'false')
        $script:Bicep | Should -Match '(?m)^var versionRetentionRulesStaging = versionRetentionStagingEnabled\s*$'
        $script:Bicep | Should -Match '(?m)^var versionRetentionRulesProd = versionRetentionProdEnabled\s*$'
    }

    It 'the rule template deletes versions only, by creation age, block blobs only' {
        $script:FuncBody | Should -Not -BeNullOrEmpty
        $script:FuncBody | Should -Match 'version: \{ delete: \{ daysAfterCreationGreaterThan: days \} \}'
        $script:FuncBody | Should -Not -Match 'baseBlob' -Because 'a current blob must never be deleted by these rules'
        $script:FuncBody | Should -Not -Match 'snapshot|tierTo'
        $script:FuncBody | Should -Match "blobTypes: \['blockBlob'\]"
        $script:FuncBody | Should -Match "name: 'expire-versions-\$\{days\}d-\$\{env\}'"
    }

    It 'exactly the approved prefix sets per environment and age (30 / 7 / 90 days)' {
        $calls = @(Get-RetentionCalls)
        $calls | Should -HaveCount 6
        foreach ($c in $calls) {
            $key = "$($c.Env)/$($c.Days)"
            $script:Expected.ContainsKey($key) | Should -BeTrue -Because "unexpected rule $key"
            ($c.Prefixes | Sort-Object) -join ',' | Should -Be (($script:Expected[$key] | Sort-Object) -join ',') -Because $key
        }
    }

    It 'every prefix stays in its environment, ends in a slash and is never a whole user-content container' {
        foreach ($c in Get-RetentionCalls) { Get-CallProblems $c | Should -BeNullOrEmpty }
    }

    It 'the per-user oped and inquiry data under users/{sid}/ is covered by the 30-day rule' {
        $users = @((Get-RetentionCalls | Where-Object { $_.Days -eq 30 }).Prefixes | Where-Object { $_ -eq 'user-content/users/' })
        $users | Should -HaveCount 1
        foreach ($covered in 'users/sid-1/oped-runs/r.json', 'users/sid-1/oped-sets/s.json', 'users/sid-1/inquiry-results/i.json', 'users/sid-1/oped-shares.json') {
            "user-content/$covered".StartsWith('user-content/users/', [StringComparison]::Ordinal) | Should -BeTrue
        }
    }

    It 'no rule reaches the anonymous prefixes (support-cases/ and preferences/ joined the 30-day rule, PI C3)' {
        $all = (Get-RetentionCalls).Prefixes
        foreach ($kept in 'anon-oped/x/_index.json', 'anon-oped-spend/day.json', 'anon-debate-counter/2026-11-30/a.json') {
            foreach ($container in 'user-content', 'staging-user-content') {
                foreach ($p in $all) {
                    "$container/$kept".StartsWith($p, [StringComparison]::Ordinal) | Should -BeFalse -Because "$p must not match $container/$kept"
                }
            }
        }
    }

    It 'the rules are appended after the existing rules, so existing rule positions do not move' {
        $script:Bicep | Should -Match '\], anonOpEdLifecycleRules, anonDebateCounterLifecycleRules, versionRetentionRulesStaging, versionRetentionRulesProd(, anonDebateIpCounterLifecycleRules)?(, glossaryDraftLifecycleRules)?(, communityDraftLifecycleRules)?(, topicLifecycleRules)?\)'
    }

    Context 'failing arm: the checks catch a wrong rule' {
        It 'a prefix without its trailing slash' {
            Get-CallProblems ([pscustomobject]@{ Env = 'prod'; Days = 30; Prefixes = @('user-content/users') }) | Should -Not -BeNullOrEmpty
        }
        It 'a staging rule naming a prod container' {
            Get-CallProblems ([pscustomobject]@{ Env = 'staging'; Days = 30; Prefixes = @('user-content/users/') }) | Should -Not -BeNullOrEmpty
        }
        It 'a prod rule naming a staging container' {
            Get-CallProblems ([pscustomobject]@{ Env = 'prod'; Days = 7; Prefixes = @('staging-user-content/admin/') }) | Should -Not -BeNullOrEmpty
        }
        It 'the whole user-content container' {
            Get-CallProblems ([pscustomobject]@{ Env = 'prod'; Days = 30; Prefixes = @('user-content/') }) | Should -Not -BeNullOrEmpty
        }
        It 'a mutated main.bicep that shortens user data to 7 days is caught by the prefix-set check' {
            $mutated = $script:Bicep.Replace("versionRetentionRules('prod', 30, [", "versionRetentionRules('prod', 7, [")
            $mutated | Should -Not -Be $script:Bicep
            $keys = @(Get-RetentionCalls $mutated | ForEach-Object { "$($_.Env)/$($_.Days)" })
            ($keys | Where-Object { $_ -eq 'prod/7' }).Count | Should -Be 2 -Because 'the mutation produces a second prod/7 rule, which the exact-set test rejects'
        }
        It 'a mutated template that also deletes the current blob is caught' {
            $mutated = $script:FuncBody.Replace('version: { delete:', 'baseBlob: { delete: { daysAfterModificationGreaterThan: days } }' + "`n        version: { delete:")
            $mutated | Should -Match 'baseBlob'
        }
    }
}
