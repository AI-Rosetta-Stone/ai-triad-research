# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1501 (TL p/45#836/#838): the lifecycle rules that delete anonymous debate PER-IP counter blobs (anon-debate-ip-counter/).
# They delete data, so what each can reach is pinned by a static parse of the real main.bicep, as for the per-visitor counter
# (BicepAnonDebateCounterLifecycle.Tests.ps1): the literal prefix, the container in front, block blobs only, 2 days, and that
# neither rule can reach the per-visitor counter, signed-in data or a sibling prefix.

BeforeAll {
    $script:Bicep = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw
    function Get-ParamDefault([string]$Name) {
        $m = [regex]::Match($script:Bicep, "(?m)^param $Name \w+ = (.+?)\s*$")
        if (-not $m.Success) { throw "param $Name not found in main.bicep" }
        $m.Groups[1].Value
    }
    function Get-RuleBlock([string]$RuleName) {
        $m = [regex]::Match($script:Bicep, "(?s)name: '$([regex]::Escape($RuleName))'.*?prefixMatch: \[([^\]]*)\]")
        if (-not $m.Success) { throw "lifecycle rule '$RuleName' not found in main.bicep" }
        [pscustomobject]@{ Body = $m.Value; PrefixMatch = $m.Groups[1].Value.Trim() }
    }
    function Resolve-Prefix([string]$Expression) {
        $v = $Expression.Trim("'")
        foreach ($n in 'azureUserContentContainerStaging', 'anonDebateIpCounterLifecyclePrefix') { $v = $v.Replace('${' + $n + '}', (Get-ParamDefault $n).Trim("'")) }
        $v
    }
    $script:StagingRule = Get-RuleBlock 'delete-anon-debate-ip-counter-staging'
    $script:ProdRule = Get-RuleBlock 'delete-anon-debate-ip-counter-prod'
}

Describe 'anonymous debate per-IP counter lifecycle rules (t/1501)' {
    It 'both environments are armed, age 2 days' {
        Get-ParamDefault 'anonDebateIpCounterLifecycleStagingEnabled' | Should -Be 'true'
        Get-ParamDefault 'anonDebateIpCounterLifecycleProdEnabled' | Should -Be 'true'
        Get-ParamDefault 'anonDebateIpCounterLifecycleAgeDays' | Should -Be '2'
    }
    It 'the prefix param allows only anon-debate-ip-counter/ and defaults to it' {
        Get-ParamDefault 'anonDebateIpCounterLifecyclePrefix' | Should -Be "'anon-debate-ip-counter/'"
        $script:Bicep | Should -Match "(?s)@allowed\(\[\s*'anon-debate-ip-counter/'\s*\]\)\s*\r?\nparam anonDebateIpCounterLifecyclePrefix string"
    }
    It 'each rule is gated on its own flag and the prefix safety check (no users/, trailing slash)' {
        $script:Bicep | Should -Match '\(anonDebateIpCounterLifecycleStagingEnabled && anonDebateIpCounterPrefixSafe\)'
        $script:Bicep | Should -Match '\(anonDebateIpCounterLifecycleProdEnabled && anonDebateIpCounterPrefixSafe\)'
        $script:Bicep | Should -Match "(?m)^var anonDebateIpCounterPrefixSafe = !empty\(anonDebateIpCounterLifecyclePrefix\) && !startsWith\(anonDebateIpCounterLifecyclePrefix, 'users/'\) && endsWith\(anonDebateIpCounterLifecyclePrefix, '/'\)"
    }
    It 'the staging rule reaches exactly staging-user-content/anon-debate-ip-counter/ and the prod rule exactly user-content/anon-debate-ip-counter/' {
        (Resolve-Prefix $script:StagingRule.PrefixMatch) | Should -Be 'staging-user-content/anon-debate-ip-counter/'
        (Resolve-Prefix $script:ProdRule.PrefixMatch) | Should -Be 'user-content/anon-debate-ip-counter/'
        $script:ProdRule.PrefixMatch | Should -Be "'user-content/`${anonDebateIpCounterLifecyclePrefix}'"
    }
    It 'neither prefix matches the per-visitor counter, siblings, signed-in or other data' {
        foreach ($rule in $script:StagingRule, $script:ProdRule) {
            $resolved = Resolve-Prefix $rule.PrefixMatch
            foreach ($kept in 'anon-debate-counter/2026-12-07/a.json', 'anon-debate-ip-counter-x/2026-12-07/a.json', 'users/someone/debates/_index.json', 'anon-oped/someone/_index.json', 'anon-oped-spend/day-2026-12-07.json', '_system/free-pool-budget/x.json') {
                foreach ($container in 'staging-user-content', 'user-content') { "$container/$kept".StartsWith($resolved, [StringComparison]::Ordinal) | Should -BeFalse -Because "$resolved must not match $container/$kept" }
            }
        }
    }
    It 'both rules delete only block blobs, by last modification and version creation, with the age param' {
        foreach ($rule in $script:StagingRule, $script:ProdRule) {
            $rule.Body | Should -Match 'baseBlob: \{ delete: \{ daysAfterModificationGreaterThan: anonDebateIpCounterLifecycleAgeDays \} \}'
            $rule.Body | Should -Match 'version: \{ delete: \{ daysAfterCreationGreaterThan: anonDebateIpCounterLifecycleAgeDays \} \}'
            $rule.Body | Should -Match "blobTypes: \['blockBlob'\]"
        }
    }
    It 'the new rules are appended after ALL existing rules in the policy (array positions do not move)' {
        $script:Bicep | Should -Match 'versionRetentionRulesStaging, versionRetentionRulesProd, anonDebateIpCounterLifecycleRules, glossaryDraftLifecycleRules(, communityDraftLifecycleRules)?(, topicLifecycleRules)?(, siteStateAppendRulesStaging, siteStateAppendRulesProd)?\)'
    }
}
