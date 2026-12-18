# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1538 (t/1524, t/1529#3 section 3): the lifecycle rules that delete the debate glossary's draft-limit records
# (glossary-draft-counter/ and glossary-draft-spend/). They delete data, so what they can reach is pinned by a static parse of the real
# main.bicep: exactly two literal top-level prefixes ending in '/', container name in front, block blobs only, 2 days, both
# environments armed, appended LAST, and the rule names that the live read-back must show.

BeforeAll {
    $script:Bicep = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw
    function Get-ParamDefault([string]$Name) {
        $m = [regex]::Match($script:Bicep, "(?m)^param $Name \w+ = (.+?)\s*$")
        if (-not $m.Success) { throw "param $Name not found in main.bicep" }
        $m.Groups[1].Value
    }
    $m = [regex]::Match($script:Bicep, "(?s)var glossaryDraftLifecyclePrefixes = \[(.*?)\]")
    $script:Prefixes = @([regex]::Matches($m.Groups[1].Value, "'([^']*)'") | ForEach-Object { $_.Groups[1].Value })
    $m = [regex]::Match($script:Bicep, "(?s)var glossaryDraftLifecycleRules = flatten\(.*?\r?\n\)\)\)")
    $script:Rules = $m.Value
}

Describe 'debate glossary draft-limit lifecycle rules (t/1538)' {
    It 'covers exactly the two literal prefixes, each top-level, ending in a slash, never under users/' {
        $script:Prefixes | Should -Be @('glossary-draft-counter/', 'glossary-draft-spend/')
        foreach ($p in $script:Prefixes) {
            $p | Should -Match '^[a-z][a-z0-9-]*/$'
            $p | Should -Not -Match '^users/'
        }
    }
    It 'both environments are armed, age 2 days' {
        Get-ParamDefault 'glossaryDraftLifecycleStagingEnabled' | Should -Be 'true'
        Get-ParamDefault 'glossaryDraftLifecycleProdEnabled' | Should -Be 'true'
        Get-ParamDefault 'glossaryDraftLifecycleAgeDays' | Should -Be '2'
    }
    It 'the rules block was found' {
        $script:Rules | Should -Not -BeNullOrEmpty
    }
    It 'staging reaches only staging-user-content plus the prefix, prod only user-content plus the prefix' {
        $script:Rules | Should -Match "prefixMatch: \['\$\{azureUserContentContainerStaging\}/\$\{prefix\}'\]"
        $script:Rules | Should -Match "prefixMatch: \['user-content/\$\{prefix\}'\]"
        ([regex]::Matches($script:Rules, 'prefixMatch:')).Count | Should -Be 2
    }
    It 'rule names are delete-(prefix without its slash)-staging and -prod, so the read-back is 4 known names' {
        $script:Rules | Should -Match "name: 'delete-\$\{replace\(prefix, '/', ''\)\}-staging'"
        $script:Rules | Should -Match "name: 'delete-\$\{replace\(prefix, '/', ''\)\}-prod'"
        foreach ($p in $script:Prefixes) { foreach ($e in 'staging', 'prod') { "delete-$($p.TrimEnd('/'))-$e" | Should -Match '^delete-glossary-draft-(counter|spend)-(staging|prod)$' } }
    }
    It 'each rule deletes only block blobs, by last modification and version creation, with the age param' {
        ([regex]::Matches($script:Rules, "blobTypes: \['blockBlob'\]")).Count | Should -Be 2
        ([regex]::Matches($script:Rules, 'baseBlob: \{ delete: \{ daysAfterModificationGreaterThan: glossaryDraftLifecycleAgeDays \} \}')).Count | Should -Be 2
        ([regex]::Matches($script:Rules, 'version: \{ delete: \{ daysAfterCreationGreaterThan: glossaryDraftLifecycleAgeDays \} \}')).Count | Should -Be 2
    }
    It 'no prefix is a prefix of another prefix in the policy (checked against the other anonymous and signed-in prefixes)' {
        foreach ($p in $script:Prefixes) {
            foreach ($kept in 'anon-debate-counter/x', 'anon-debate-ip-counter/x', 'anon-oped/x', 'anon-oped-spend/x', 'users/someone/x', '_system/free-pool-budget/x', 'glossary-draft-x/y') {
                $kept.StartsWith($p, [StringComparison]::Ordinal) | Should -BeFalse -Because "$p must not match $kept"
            }
        }
        'glossary-draft-counter/a'.StartsWith('glossary-draft-spend/', [StringComparison]::Ordinal) | Should -BeFalse
    }
    It 'is appended after all existing rules (array positions do not move)' {
        $script:Bicep | Should -Match 'versionRetentionRulesProd, anonDebateIpCounterLifecycleRules, glossaryDraftLifecycleRules(, communityDraftLifecycleRules)?(, topicLifecycleRules)?(, siteStateAppendRulesStaging, siteStateAppendRulesProd)?\)'
    }
}
