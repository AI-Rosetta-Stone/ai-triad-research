# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/515 (TL p/45#876; t/185, t/447): the lifecycle rules that delete anonymous community drafts and their claim markers
# (blob path community/_drafts/ inside the community container, as AzureBlobBackend.containerFor stores it). They delete data, so
# what they can reach is pinned by a static parse of the real main.bicep: one literal prefix ending in '/', the container name in
# front, block blobs only, 2 days, both environments armed, appended last, and no reach into the published community items.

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
        $v = $Expression.Trim("'").Replace('${communityDraftBlobPrefix}', 'community/_drafts/')
        $v.Replace('${azureCommunityContainerStaging}', (Get-ParamDefault 'azureCommunityContainerStaging').Trim("'"))
    }
    $script:StagingRule = Get-RuleBlock 'delete-community-drafts-staging'
    $script:ProdRule = Get-RuleBlock 'delete-community-drafts-prod'
}

Describe 'community draft lifecycle rules (t/515)' {
    It 'the blob prefix is the literal community/_drafts/ (trailing slash)' {
        $script:Bicep | Should -Match "(?m)^var communityDraftBlobPrefix = 'community/_drafts/'\s*$"
    }
    It 'both environments are armed, age 2 days' {
        Get-ParamDefault 'communityDraftLifecycleStagingEnabled' | Should -Be 'true'
        Get-ParamDefault 'communityDraftLifecycleProdEnabled' | Should -Be 'true'
        Get-ParamDefault 'communityDraftLifecycleAgeDays' | Should -Be '2'
    }
    It 'staging reaches exactly staging-community/community/_drafts/ and prod exactly community/community/_drafts/' {
        (Resolve-Prefix $script:StagingRule.PrefixMatch) | Should -Be 'staging-community/community/_drafts/'
        (Resolve-Prefix $script:ProdRule.PrefixMatch) | Should -Be 'community/community/_drafts/'
        $script:ProdRule.PrefixMatch | Should -Be "'community/`${communityDraftBlobPrefix}'"
    }
    It 'neither prefix matches published community items, a sibling or user-content' {
        foreach ($rule in $script:StagingRule, $script:ProdRule) {
            $resolved = Resolve-Prefix $rule.PrefixMatch
            foreach ($kept in 'community/chats/x.json', 'community/debates/x.json', 'community/inquiries/x.json', 'community/opeds/x.json', 'community/_drafts-x/y.json', '_drafts/x.json', 'users/someone/x.json') {
                foreach ($container in 'staging-community', 'community', 'user-content') {
                    "$container/$kept".StartsWith($resolved, [StringComparison]::Ordinal) | Should -BeFalse -Because "$resolved must not match $container/$kept"
                }
            }
            # the draft and claim blobs it is meant for
            foreach ($hit in 'community/_drafts/abc.json', 'community/_drafts/claims/abc.json') {
                ($resolved.Split('/')[0] + '/' + $hit).StartsWith($resolved, [StringComparison]::Ordinal) | Should -BeTrue
            }
        }
    }
    It 'both rules delete only block blobs, by last modification and version creation, with the age param' {
        foreach ($rule in $script:StagingRule, $script:ProdRule) {
            $rule.Body | Should -Match 'baseBlob: \{ delete: \{ daysAfterModificationGreaterThan: communityDraftLifecycleAgeDays \} \}'
            $rule.Body | Should -Match 'version: \{ delete: \{ daysAfterCreationGreaterThan: communityDraftLifecycleAgeDays \} \}'
            $rule.Body | Should -Match "blobTypes: \['blockBlob'\]"
        }
    }
    It 'is appended after all existing rules (array positions do not move)' {
        $script:Bicep | Should -Match 'glossaryDraftLifecycleRules, communityDraftLifecycleRules(, topicLifecycleRules)?(, siteStateAppendRulesStaging, siteStateAppendRulesProd)?\)'
    }
}
