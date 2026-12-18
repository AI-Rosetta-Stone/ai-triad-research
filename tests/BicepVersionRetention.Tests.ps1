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
        'prod/30'    = @('user-content/users/', 'community/', 'brief-exports/', 'user-content/support-cases/', 'user-content/preferences/', 'user-content/site-state/')
        'prod/7'    = @('user-content/_system/', 'user-content/public/', 'user-content/mnt/', 'user-content/admin/')
        'prod/90'    = @('analytics/')
        'staging/30' = @('staging-user-content/users/', 'staging-community/', 'staging-brief-exports/', 'staging-user-content/support-cases/', 'staging-user-content/preferences/', 'staging-user-content/site-state/')
        'staging/7' = @('staging-user-content/_system/', 'staging-user-content/public/', 'staging-user-content/mnt/', 'staging-user-content/admin/')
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

    # t/2427 (PI D-195 option c, Security): site-state/ holds the site's only copies, so it gets the 30-day VERSION rule and no
    # delete or age rule of any kind may reach it. A static parse of the template: every quoted prefix literal in main.bicep that
    # could cover user-content/site-state/ must be a version-retention prefix, and the prefix itself appears exactly once per environment.
    Context 'site-state/ (t/2427)' {
        It 'is in the 30-day version rule of its own environment, once, and in no other rule call' {
            foreach ($pair in @(@('prod', 'user-content/site-state/'), @('staging', 'staging-user-content/site-state/'))) {
                $hits = @(Get-RetentionCalls | Where-Object { $_.Prefixes -contains $pair[1] })
                $hits | Should -HaveCount 1
                $hits[0].Env | Should -Be $pair[0]
                $hits[0].Days | Should -Be 30
            }
            # 4 literals: the two 30-day block-blob version-rule entries and the two siteStateAppendVersionRules calls (t/2427 criterion 7); nothing else may name the prefix.
            @([regex]::Matches($script:Bicep, "'(staging-)?user-content/site-state/'")).Count | Should -Be 4 -Because 'no delete, age or topic rule may name the prefix'
        }

        It 'append blobs under site-state/ get the same 30-day VERSION delete as their own rule: appendBlob only, version action only, no baseBlob action, prefix only site-state/ (t/2427 criterion 7, TL p/45#1491)' {
            $fn = [regex]::Match($script:Bicep, "(?s)func siteStateAppendVersionRules\(.*?\n\]").Value
            $fn | Should -Not -BeNullOrEmpty
            $fn | Should -Match "blobTypes: \['appendBlob'\]"
            $fn | Should -Match 'version: \{ delete: \{ daysAfterCreationGreaterThan: 30 \} \}'
            $fn | Should -Not -Match 'baseBlob'
            $fn | Should -Not -Match 'tierTo'
            $fn | Should -Not -Match 'snapshot'
            $fn | Should -Match 'prefixMatch: \[prefix\]'
            $script:Bicep | Should -Match "(?m)^var siteStateAppendRulesStaging = siteStateAppendVersionRules\('staging', versionRetentionStagingEnabled, 'staging-user-content/site-state/'\)\s*$"
            $script:Bicep | Should -Match "(?m)^var siteStateAppendRulesProd = siteStateAppendVersionRules\('prod', versionRetentionProdEnabled, 'user-content/site-state/'\)\s*$"
        }

        It 'no other lifecycle prefix literal in the template covers it (a delete or age rule on user-content/ or site-state/ would delete the only copy)' {
            $retention = @((Get-RetentionCalls).Prefixes)
            foreach ($container in 'user-content', 'staging-user-content') {
                $blob = "$container/site-state/state.json"
                $covering = @([regex]::Matches($script:Bicep, "'((?:staging-)?user-content/[a-z0-9_/-]*)'") | ForEach-Object { $_.Groups[1].Value } |
                        Where-Object { $_.EndsWith('/') -and $blob.StartsWith($_, [StringComparison]::Ordinal) } | Sort-Object -Unique)
                @($covering | Where-Object { $_ -notin $retention }) | Should -BeNullOrEmpty -Because "no non-version rule may cover $blob"
            }
        }

        It 'failing arm: a delete-style prefix on the whole container would be caught by the same parse' {
            $bad = $script:Bicep + "`nvar x = ['user-content/']`n"
            $blob = 'user-content/site-state/state.json'
            $covering = @([regex]::Matches($bad, "'((?:staging-)?user-content/[a-z0-9_/-]*)'") | ForEach-Object { $_.Groups[1].Value } |
                    Where-Object { $_.EndsWith('/') -and $blob.StartsWith($_, [StringComparison]::Ordinal) })
            @($covering | Where-Object { $_ -notin @((Get-RetentionCalls).Prefixes) }) | Should -Not -BeNullOrEmpty
        }

        # Platform Architect + Security on #7797 (t/2427#4, p/249#353): the delete rules build their prefix by INTERPOLATION
        # ('user-content/${anonOpEdLifecyclePrefix}'), which the literal scan above cannot see. Resolve every interpolated
        # prefixMatch with the template's own defaults and @allowed values, and judge the RESOLVED prefixes.
        It 'every interpolated prefixMatch resolves (default and every @allowed value) to a non-empty, slash-ended prefix that cannot cover site-state/' {
            function Resolve-Name([string]$Name) {
                $allowed = [regex]::Match($script:Bicep, "(?s)@allowed\(\[([^\]]*)\]\)\s*param $Name string")
                if ($allowed.Success) { return @([regex]::Matches($allowed.Groups[1].Value, "'([^']*)'") | ForEach-Object { $_.Groups[1].Value }) }
                $p = [regex]::Match($script:Bicep, "(?m)^param $Name string = '([^']*)'")
                if ($p.Success) { return @($p.Groups[1].Value) }
                $v = [regex]::Match($script:Bicep, "(?m)^var $Name = '([^']*)'")
                if ($v.Success) { return @($v.Groups[1].Value) }
                if ($Name -eq 'prefix') {
                    $arr = [regex]::Match($script:Bicep, "(?s)var glossaryDraftLifecyclePrefixes = \[(.*?)\]")
                    return @([regex]::Matches($arr.Groups[1].Value, "'([^']*)'") | ForEach-Object { $_.Groups[1].Value })
                }
                throw "cannot resolve `${$Name} in a prefixMatch: add it to this test (a new interpolated prefix must be judged)"
            }
            $templates = @([regex]::Matches($script:Bicep, "(?m)^\s*prefixMatch: \['([^']*\$\{[^']*)'\]") | ForEach-Object { $_.Groups[1].Value })
            $templates.Count | Should -BeGreaterThan 8 -Because 'the parse must see the interpolated delete rules (not vacuous)'
            $resolvedAll = @()
            foreach ($t in $templates) {
                $names = @([regex]::Matches($t, '\$\{(\w+)\}') | ForEach-Object { $_.Groups[1].Value })
                $options = @('')
                $options = @($t)
                foreach ($n in $names) {
                    $vals = @(Resolve-Name $n)
                    $options = @($options | ForEach-Object { $o = $_; $vals | ForEach-Object { $o.Replace('${' + $n + '}', $_) } })
                }
                $resolvedAll += $options
            }
            foreach ($r in $resolvedAll) {
                $r | Should -Match '^[a-z0-9-]+/[a-z0-9_-]+/(?:[a-z0-9_-]+/)?$' -Because "resolved prefix '$r' must name a container and a non-empty slash-ended prefix"
                foreach ($blob in 'user-content/site-state/x.json', 'staging-user-content/site-state/x.json') {
                    $blob.StartsWith($r, [StringComparison]::Ordinal) | Should -BeFalse -Because "resolved prefix '$r' would cover $blob"
                }
            }
        }

        # Second Opinion on #7797 (p/299#131): the three anonymous-data DELETE rules take their prefix from a deploy parameter. Their
        # ...PrefixSafe guards must also refuse anything under (or leading to) a protected state prefix, from ONE shared list.
        It 'the three delete-rule prefix guards all refuse the shared protected list (site-state/), which names only site-state/' {
            $script:Bicep | Should -Match "(?m)^var protectedStatePrefixes = \['site-state/'\]\s*$"
            foreach ($n in 'anonOpEd', 'anonDebateCounter', 'anonDebateIpCounter') {
                $line = [regex]::Match($script:Bicep, "(?m)^var ${n}PrefixSafe = .*$").Value
                $line | Should -Not -BeNullOrEmpty
                $line | Should -Match ([regex]::Escape("empty(filter(protectedStatePrefixes, p => startsWith(${n}LifecyclePrefix, p) || startsWith(p, ${n}LifecyclePrefix)))"))
                $line | Should -Match ([regex]::Escape("!startsWith(${n}LifecyclePrefix, 'users/')")) -Because 'the original guards stay'
            }
        }

        It 'each of those prefix parameters is also pinned by @allowed to one value that is not under the protected list' {
            foreach ($n in 'anonOpEdLifecyclePrefix', 'anonDebateCounterLifecyclePrefix', 'anonDebateIpCounterLifecyclePrefix') {
                $m = [regex]::Match($script:Bicep, "(?s)@allowed\(\[([^\]]*)\]\)\s*param $n string = '([^']*)'")
                $m.Success | Should -BeTrue -Because $n
                $vals = @([regex]::Matches($m.Groups[1].Value, "'([^']*)'") | ForEach-Object { $_.Groups[1].Value })
                $vals | Should -HaveCount 1
                $vals[0] | Should -Be $m.Groups[2].Value
                $vals[0] | Should -Not -Match '^site-state/|^site-state$'
            }
        }

        It 'failing arm: a resolved prefix that is empty or is site-state/ itself is caught' {
            foreach ($bad in 'user-content/', 'user-content/site-state/', 'staging-user-content/site-state/') {
                $caught = ($bad -notmatch '^[a-z0-9-]+/[a-z0-9_-]+/(?:[a-z0-9_-]+/)?$') -or ('user-content/site-state/x.json'.StartsWith($bad, [StringComparison]::Ordinal)) -or ('staging-user-content/site-state/x.json'.StartsWith($bad, [StringComparison]::Ordinal))
                $caught | Should -BeTrue -Because $bad
            }
        }
    }

    It 'the rules are appended after the existing rules, so existing rule positions do not move' {
        $script:Bicep | Should -Match '\], anonOpEdLifecycleRules, anonDebateCounterLifecycleRules, versionRetentionRulesStaging, versionRetentionRulesProd(, anonDebateIpCounterLifecycleRules)?(, glossaryDraftLifecycleRules)?(, communityDraftLifecycleRules)?(, topicLifecycleRules)?(, siteStateAppendRulesStaging, siteStateAppendRulesProd)?\)'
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
