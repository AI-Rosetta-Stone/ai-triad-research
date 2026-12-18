# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2178 criterion 7 (blob half): two blob containers per environment for non-default topics, split by who may read
# (`topics` private, `topics-published` published; staging has its own `staging-` pair), kind-first blob names, lifecycle
# rules generated from ONE kind array, container-scoped roles only. These tests read deploy/azure/main.bicep as text and pin
# the properties Security's conditions (t/2178#13) and the TL's rulings (t/1951#8, #10; t/2161#19) rest on, in both
# directions: staging may not reference prod's pair and prod may not reference staging's.
Describe 'main.bicep topic storage (t/2178 criterion 7)' {
    BeforeAll {
        $root = Split-Path $PSScriptRoot -Parent
        $script:Bicep = Get-Content -LiteralPath (Join-Path $root 'deploy' 'azure' 'main.bicep') -Raw
        $script:Prod = @(
            @{ Name = 'topics'; Symbol = 'topicsContainer' }, @{ Name = 'topics-published'; Symbol = 'topicsPublishedContainer' }
        )
        $script:Stg = @(
            @{ Name = 'staging-topics'; Symbol = 'stagingTopicsContainer' }, @{ Name = 'staging-topics-published'; Symbol = 'stagingTopicsPublishedContainer' }
        )
        $script:All = $script:Prod + $script:Stg
    }

    Context 'containers' {
        It 'declares each of the four with publicAccess None and NOTHING else (settings copied from the existing containers, not defaulted)' {
            foreach ($c in $script:All) {
                $script:Bicep | Should -Match "resource $($c.Symbol) 'Microsoft\.Storage/storageAccounts/blobServices/containers@[0-9-]+' = \{\s*parent: blobService\s*name: '$([regex]::Escape($c.Name))'\s*properties: \{\s*publicAccess: 'None'\s*\}\s*\}"
            }
        }

        It 'never declares one of them as `existing` (it would collide with the declared one at deploy time, t/2209)' {
            $script:Bicep | Should -Not -Match "blobServices/containers@[0-9-]+'\s+existing"
        }

        It 'names the staging pair with the staging- prefix and the prod pair without it' {
            foreach ($c in $script:Prod) { $c.Name | Should -Not -Match '^staging-' }
            foreach ($c in $script:Stg) { $c.Name | Should -Match '^staging-' }
        }
    }

    Context 'role assignments are container-scoped, per environment, never the other environment' {
        It 'gives the PROD app Blob Data Contributor on its own pair only, scoped to the declared container symbol' {
            foreach ($c in $script:Prod) {
                $script:Bicep | Should -Match "'Microsoft\.Authorization/roleAssignments@[0-9-]+' = \{\s*scope: $($c.Symbol)\s*name: guid\($($c.Symbol)\.id, containerApp\.id, blobDataContributorRoleId\)\s*properties: \{\s*principalId: containerApp\.identity\.principalId"
            }
        }

        It 'gives the STAGING app Blob Data Contributor on its own pair only, scoped to the declared container symbol' {
            foreach ($c in $script:Stg) {
                $script:Bicep | Should -Match "'Microsoft\.Authorization/roleAssignments@[0-9-]+' = \{\s*scope: $($c.Symbol)\s*name: guid\($($c.Symbol)\.id, containerAppStaging\.id, blobDataContributorRoleId\)\s*properties: \{\s*principalId: containerAppStaging\.identity\.principalId"
            }
        }

        It 'never pairs the staging app with a prod topic container, or the prod app with a staging one' {
            foreach ($c in $script:Prod) { $script:Bicep | Should -Not -Match "scope: $($c.Symbol)\s*name: guid\($($c.Symbol)\.id, containerAppStaging" }
            foreach ($c in $script:Stg) { $script:Bicep | Should -Not -Match "scope: $($c.Symbol)\s*name: guid\($($c.Symbol)\.id, containerApp\.id" }
        }

        It 'declares no role assignment for either app at the storage account scope (t/2186 narrowed it; none is added back)' {
            $script:Bicep | Should -Not -Match "scope: storageAccount\s*name: guid\(storageAccount\.id, containerApp"
        }

        It 'gives the deploy identity Blob Data Reader (not Contributor) on the two PRIVATE containers only, scoped to the declared symbol, so the gate can see them' {
            foreach ($c in @($script:Prod[0], $script:Stg[0])) {
                $script:Bicep | Should -Match "= if \(!empty\(deployIdentityObjectId\)\) \{\s*scope: $($c.Symbol)\s*name: guid\($($c.Symbol)\.id, deployIdentityObjectId, blobDataReaderRoleId\)"
            }
        }

        It 'gives NO identity but the app a role on a PUBLISHED container: no deploy-identity Reader, no named grant (Security t/2161#15, p/249#320)' {
            foreach ($c in @($script:Prod[1], $script:Stg[1])) {
                $script:Bicep | Should -Not -Match "scope: $($c.Symbol)\s*name: guid\($($c.Symbol)\.id, deployIdentityObjectId"
                $script:Bicep | Should -Not -Match "(?s)scope: $($c.Symbol)\s*name: guid\($($c.Symbol)\.id, (?!containerApp(Staging)?\.id)"
            }
        }
    }

    Context 'the kind array and the lifecycle rules generated from it' {
        BeforeAll {
            $m = [regex]::Match($script:Bicep, 'var topicBlobKinds = \[(?<body>.*?)\n\]', 'Singleline')
            $script:KindBody = $m.Groups['body'].Value
            $script:Kinds = @([regex]::Matches($script:KindBody, "\{ name: '(?<n>[a-z-]+)', class: '(?<c>[a-z]+)', versionRetentionDays: (?<v>\d+), deleteAfterDays: (?<d>\d+) \}") | ForEach-Object {
                    [pscustomobject]@{ Name = $_.Groups['n'].Value; Class = $_.Groups['c'].Value; Version = [int]$_.Groups['v'].Value; Delete = [int]$_.Groups['d'].Value }
                })
        }

        It 'has the twelve kinds ServerStorage froze (t/2161#16), each name once' {
            $script:Kinds.Count | Should -Be 12
            ($script:Kinds.Name | Sort-Object -Unique).Count | Should -Be 12
            ($script:Kinds.Name | Sort-Object) -join ',' | Should -Be ((@('users', 'preferences', 'support-cases', 'community-moderation', 'community-glossary', 'community-drafts', 'anon-oped', 'glossary-draft', 'brief-exports', 'state', 'admin', 'community-published') | Sort-Object) -join ',')
        }

        It 'gives every kind an EXPLICIT class of private or published, and exactly one published kind (community-published)' {
            foreach ($k in $script:Kinds) { $k.Class | Should -BeIn @('private', 'published') }
            @($script:Kinds | Where-Object Class -eq 'published').Name | Should -Be @('community-published')
        }

        It 'gives every kind exactly one retention action (a version age or a delete age), never both and never neither' {
            foreach ($k in $script:Kinds) { (($k.Version -gt 0) -xor ($k.Delete -gt 0)) | Should -BeTrue -Because $k.Name }
        }

        It 'mirrors today''s ages: drafts and anonymous op-eds 2 days, brief exports 30 days, state and admin 7 days of versions, the rest 30' {
            $age = @{}; foreach ($k in $script:Kinds) { $age[$k.Name] = if ($k.Delete -gt 0) { "delete-$($k.Delete)" } else { "versions-$($k.Version)" } }
            $age['community-drafts'] | Should -Be 'delete-2'
            $age['anon-oped'] | Should -Be 'delete-2'
            $age['glossary-draft'] | Should -Be 'delete-2'
            $age['brief-exports'] | Should -Be 'delete-30'
            $age['state'] | Should -Be 'versions-7'
            $age['admin'] | Should -Be 'versions-7'
            foreach ($n in 'users', 'preferences', 'support-cases', 'community-moderation', 'community-glossary', 'community-published') { $age[$n] | Should -Be 'versions-30' }
        }

        It 'maps class to container with the prod and staging tables and selects by <container>/<kind>/ (a literal prefix with a trailing slash)' {
            $script:Bicep | Should -Match "var topicContainersProd = \{ private: 'topics', published: 'topics-published' \}"
            $script:Bicep | Should -Match "var topicContainersStaging = \{ private: 'staging-topics', published: 'staging-topics-published' \}"
            $script:Bicep | Should -Match '\$\{topicContainersProd\[k\.class\]\}/\$\{k\.name\}/'
            $script:Bicep | Should -Match '\$\{topicContainersStaging\[k\.class\]\}/\$\{k\.name\}/'
        }

        It 'has the same kind names and classes as topicBlobKinds.ts, both ways (t/2161#17, Platform Architect t/2182 precondition 8)' {
            $root = Split-Path $PSScriptRoot -Parent
            $ts = Get-Content -LiteralPath (Join-Path $root 'taxonomy-editor' 'src' 'server' 'storage' 'topicBlobKinds.ts') -Raw
            $tbl = [regex]::Match($ts, 'TOPIC_BLOB_KIND_CLASS = \{(?<b>.*?)\n\}', 'Singleline')
            $tbl.Success | Should -BeTrue -Because 'the TOPIC_BLOB_KIND_CLASS table was not found in topicBlobKinds.ts'
            $tsKinds = @([regex]::Matches($tbl.Groups['b'].Value, "(?m)^\s*'?(?<n>[a-z-]+)'?:\s*'(?<c>private|published)'") | ForEach-Object { "$($_.Groups['n'].Value)=$($_.Groups['c'].Value)" } | Sort-Object)
            # An entry the name pattern does not recognise (a digit, an underscore) must fail, never be dropped silently (PA, t/2182#27): every non-blank, non-comment line of the table is an entry.
            $entryLines = @($tbl.Groups['b'].Value -split "`r?`n" | Where-Object { $_.Trim() -ne '' -and $_.Trim() -notmatch '^(//|/\*|\*)' })
            $tsKinds.Count | Should -Be $entryLines.Count -Because "the table has $($entryLines.Count) entry lines but only $($tsKinds.Count) matched the kind pattern: an entry name or class this test does not recognise would be dropped"
            $bicepKinds = @($script:Kinds | ForEach-Object { "$($_.Name)=$($_.Class)" } | Sort-Object)
            $tsKinds.Count | Should -BeGreaterThan 0
            @($tsKinds | Where-Object { $_ -notin $bicepKinds }) | Should -BeNullOrEmpty -Because 'a kind (or class) in topicBlobKinds.ts that main.bicep does not have'
            @($bicepKinds | Where-Object { $_ -notin $tsKinds }) | Should -BeNullOrEmpty -Because 'a kind (or class) in main.bicep that topicBlobKinds.ts does not have'
            ($tsKinds -join ',') | Should -Be ($bicepKinds -join ',')
        }

        It 'has the same container names as topicBlobKinds.ts TOPIC_CONTAINERS' {
            $root = Split-Path $PSScriptRoot -Parent
            $ts = Get-Content -LiteralPath (Join-Path $root 'taxonomy-editor' 'src' 'server' 'storage' 'topicBlobKinds.ts') -Raw
            $ts | Should -Match "prod: Object\.freeze\(\{ private: 'topics', published: 'topics-published' \}\)"
            $ts | Should -Match "staging: Object\.freeze\(\{ private: 'staging-topics', published: 'staging-topics-published' \}\)"
        }

        It 'never selects a bare container (no rule may reach every kind), and the policy includes the generated rules' {
            $script:Bicep | Should -Not -Match "prefixMatch: \['(staging-)?topics(-published)?/?'\]"
            $script:Bicep | Should -Match 'communityDraftLifecycleRules, topicLifecycleRules(, siteStateAppendRulesStaging, siteStateAppendRulesProd)?\)'
        }

        It 'deletes versions together with the base blob for the two delete ages, and base blobs never for the version-retention rules' {
            $script:Bicep | Should -Match "func topicDeleteRule\(env string, days int, prefixes string\[\]\) object\[\] => (?:empty\(prefixes\) \? \[\] : )?\[[\s\S]*?baseBlob: \{ delete: \{ daysAfterModificationGreaterThan: days \} \}[\s\S]*?version: \{ delete: \{ daysAfterCreationGreaterThan: days \} \}"
            foreach ($env in 'prod', 'staging') {
                $script:Bicep | Should -Match "versionRetentionRules\('topics-$env', 30,"
                $script:Bicep | Should -Match "versionRetentionRules\('topics-$env', 7,"
                $script:Bicep | Should -Match "topicDeleteRule\('topics-$env', 2,"
                $script:Bicep | Should -Match "topicDeleteRule\('topics-$env', 30,"
            }
        }

        It 'emits NO rule for an empty prefix list: an empty prefixMatch selects every blob in the account (Second Opinion, #7658)' {
            $script:Bicep | Should -Match 'func versionRetentionRules\(env string, days int, prefixes string\[\]\) object\[\] => empty\(prefixes\) \? \[\] : \['
            $script:Bicep | Should -Match 'func topicDeleteRule\(env string, days int, prefixes string\[\]\) object\[\] => empty\(prefixes\) \? \[\] : \['
        }

        It 'keeps the two abuse counters out of the topic rules (they stay site-wide in user-content)' {
            $script:KindBody | Should -Not -Match 'counter'
        }
    }
}
