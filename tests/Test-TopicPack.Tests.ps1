# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Test-TopicPack (t/3182)' -Tag 'topic','config' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        $script:FixturePack = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a'
        # A git identity of the test's own: a CI runner has none, and without one the packs are saved but not committed.
        $script:Saved = @{}
        foreach ($name in 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME') { $script:Saved[$name] = [Environment]::GetEnvironmentVariable($name) }
        $gitHome = Join-Path $TestDrive 'home'
        $null = New-Item -ItemType Directory -Path $gitHome -Force
        [System.IO.File]::WriteAllText((Join-Path $gitHome '.gitconfig'), "[user]`n`tname = Test Person`n`temail = test@example.invalid`n")
        $env:HOME = $gitHome; $env:USERPROFILE = $gitHome; $env:XDG_CONFIG_HOME = $gitHome
    }
    AfterAll {
        $env:AI_TRIAD_DATA_ROOT = $null
        foreach ($name in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($name, $script:Saved[$name]) }
    }

    BeforeEach {
        $script:Pack = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null = New-RSTopicPack -Path $script:Pack -Name 'Tidal power'
        Copy-Item -LiteralPath (Join-Path $script:FixturePack 'topic.json') -Destination (Join-Path $script:Pack 'topic.json')
        New-Item -ItemType Directory -Path (Join-Path $script:Pack 'taxonomy') -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $script:FixturePack 'taxonomy' 'data') -Destination (Join-Path $script:Pack 'taxonomy' 'data') -Recurse
        Copy-Item -Path (Join-Path $script:FixturePack 'personas' '*') -Destination (Join-Path $script:Pack 'personas') -Recurse
        'MIT License — made-up test pack' | Set-Content -LiteralPath (Join-Path $script:Pack 'LICENSE.md')

        $manifest = Get-Content -Raw -LiteralPath (Join-Path $script:Pack 'topic.json') | ConvertFrom-Json
        $situationPath = Join-Path $script:Pack 'taxonomy' 'data' 'situations.json'
        $situations = Get-Content -Raw -LiteralPath $situationPath | ConvertFrom-Json
        foreach ($node in @($situations.nodes)) {
            $entries = [ordered]@{}
            foreach ($camp in @($manifest.camps)) { $entries[[string]$camp.key] = [pscustomobject]@{ belief = 'B'; desire = 'D'; intention = 'I' } }
            $node.interpretations = [pscustomobject]$entries
        }
        $situations | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $situationPath

        $docDir = Join-Path $script:Pack 'sources' 'doc-1'
        New-Item -ItemType Directory -Path $docDir -Force | Out-Null
        @{ id = 'doc-1'; title = 'Made-up tidal source'; url = 'https://example.invalid/tidal'; pov_tags = @('builder') } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $docDir 'metadata.json')
        "# Tidal source`n`nMeasured output was high. $('More was said about the tide. ' * 10)" | Set-Content -LiteralPath (Join-Path $docDir 'snapshot.md')
        & (Get-Module RosettaStone) { param($P) Save-RSPackCommit -Path $P -Files @('doc-1/metadata.json', 'doc-1/snapshot.md') -Message 'source' } (Join-Path $script:Pack 'sources') | Out-Null
        $nodeId = [string]$manifest.camps[0].key
        $campFile = Get-Content -Raw -LiteralPath (Join-Path $script:Pack 'taxonomy' 'data' $manifest.camps[0].taxonomyFile) | ConvertFrom-Json
        $firstNode = [string]$campFile.nodes[0].id
        $summaries = Join-Path $script:Pack 'summaries'
        New-Item -ItemType Directory -Path $summaries -Force | Out-Null
        $povSummaries = [ordered]@{}
        foreach ($camp in @($manifest.camps)) {
            $points = if ($camp.key -eq $nodeId) { @(@{ taxonomy_node_id = $firstNode; point = 'Tidal evidence'; verbatim = 'Measured output'; extraction_confidence = 0.9 }) } else { @() }
            $povSummaries[[string]$camp.key] = [ordered]@{ key_points = $points }
        }
        @{ doc_id = 'doc-1'; pov_summaries = $povSummaries; factual_claims = @() } | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $summaries 'doc-1.json')

        $env:AI_TRIAD_DATA_ROOT = $script:Pack
        InModuleScope AITriad { Initialize-DataConfig }
        $tax = Join-Path $script:Pack 'taxonomy' 'data'
        $null = Build-NodeSourceIndex -SummariesDir $summaries -TaxonomyDir $tax -OutputPath (Join-Path $tax 'source_index.json') -SourcesDir (Join-Path $script:Pack 'sources')
        $null = Export-SourcesIndex -SourcesDir (Join-Path $script:Pack 'sources') -OutputPath (Join-Path $tax 'sources-index.json')
    }

    It 'passes a complete made-up topic and reports its sourced share' {
        $r = Test-TopicPack -Path $script:Pack
        $r.Passed | Should -BeTrue -Because (@($r.Findings | ForEach-Object { "$($_.Code): $($_.Path): $($_.Message)" }) -join "`n")
        $r.Findings.Count | Should -Be 0
        $r.Measures.Documents | Should -Be 1
        $r.Measures.Evidenced | Should -Be 1
        $r.Measures.IndexCurrent | Should -BeTrue
    }

    It 'blocks a quoted source without a web address, and accepts one with (t/3482)' {
        $meta = Join-Path $script:Pack 'sources' 'doc-1' 'metadata.json'
        foreach ($url in $null, 'file:///C:/papers/tidal.pdf', 'C:\papers\tidal.pdf', 'tidal.example/paper') {
            @{ id = 'doc-1'; title = 'Made-up tidal source'; url = $url } | ConvertTo-Json | Set-Content -LiteralPath $meta
            $found = @((Test-TopicPack -Path $script:Pack).Findings | Where-Object Code -EQ 'source_address_missing')
            $found.Count | Should -Be 1 -Because "url '$url' is not a web address"
            $found[0].Severity | Should -Be 'error'
            $found[0].Message | Should -Match "'doc-1'.*leave the document out"
        }
        @{ id = 'doc-1'; title = 'Made-up tidal source'; url = 'http://example.invalid/tidal' } | ConvertTo-Json | Set-Content -LiteralPath $meta
        @((Test-TopicPack -Path $script:Pack).Findings | Where-Object Code -EQ 'source_address_missing').Count | Should -Be 0
    }

    It 'recounts quoted words against 20% of the document, a repeated passage once (t/3482)' {
        $doc = Join-Path $script:Pack 'sources' 'doc-1'
        $words = (1..100 | ForEach-Object { "w$_" }) -join ' '
        $words | Set-Content -LiteralPath (Join-Path $doc 'snapshot.md')
        $summary = Join-Path $script:Pack 'summaries' 'doc-1.json'
        $write = { param($Quotes, $Claims) @{ doc_id = 'doc-1'; pov_summaries = @{ builder = @{ key_points = @(@{ point = 'p'; verbatim = $Quotes }) } }; factual_claims = @($Claims) } |
                ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $summary }
        $over = { @((Test-TopicPack -Path $script:Pack).Findings | Where-Object Code -EQ 'quote_limit_exceeded') }
        $first20 = (1..20 | ForEach-Object { "w$_" }) -join ' '
        # 20 words, quoted twice and once more in part: exactly the limit.
        & $write @($first20, 'w5 w6 w7') @{ claim = 'c'; verbatim = $first20; evidence_spans = @(@{ verbatim = 'w1 w2' }) }
        (& $over).Count | Should -Be 0
        & $write @($first20) @{ claim = 'c'; evidence_spans = @(@{ verbatim = 'w90' }) }
        (& $over)[0].Message | Should -Match 'quotes 21 words.*is 20 '
        & $write @('words that are not in the document ' * 5) @()
        (& $over).Count | Should -Be 1
        Remove-Item -LiteralPath (Join-Path $doc 'snapshot.md')
        @((Test-TopicPack -Path $script:Pack).Findings | Where-Object Code -EQ 'quote_limit_unverifiable').Count | Should -Be 1
    }

    It 'counts a repeated sentence once when it is also quoted inside a longer passage (t/3493)' {
        # 100 words, the limit 20. The sentence stands at the start and again inside the second passage.
        $text = 'Did the court go far? ' + ((1..10 | ForEach-Object { "w$_" }) -join ' ') + ' Did the court go far? ' + ((11..80 | ForEach-Object { "w$_" }) -join ' ')
        $text | Set-Content -LiteralPath (Join-Path $script:Pack 'sources' 'doc-1' 'snapshot.md')
        $passage = 'w10 Did the court go far? ' + ((11..19 | ForEach-Object { "w$_" }) -join ' ')   # 15 words
        @{ doc_id = 'doc-1'; factual_claims = @(@{ claim = 'c'; verbatim = @('Did the court go far?', $passage) }) } |
            ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $script:Pack 'summaries' 'doc-1.json')
        @((Test-TopicPack -Path $script:Pack).Findings | Where-Object Code -EQ 'quote_limit_exceeded').Count | Should -Be 0
    }

    It 'leaves the AI topic''s summaries alone (t/3482)' {
        @{ id = 'doc-1'; title = 'No address' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $script:Pack 'sources' 'doc-1' 'metadata.json')
        $manifestPath = Join-Path $script:Pack 'topic.json'
        $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
        $manifest.topic.id = 'ai-policy'
        $manifest | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $manifestPath
        @((Test-TopicPack -Path $script:Pack).Findings | Where-Object Code -Match '^(source_address|quote_limit)').Count | Should -Be 0
    }

    It 'reports a missing licence and a named persona file' {
        Remove-Item -LiteralPath (Join-Path $script:Pack 'LICENSE.md') -Force
        $manifestPath = Join-Path $script:Pack 'topic.json'
        $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
        Remove-Item -LiteralPath (Join-Path $script:Pack $manifest.camps[0].persona) -Force
        $r = Test-TopicPack -Path $script:Pack
        @($r.Findings | Where-Object Code -EQ 'licence_missing').Count | Should -Be 1
        @($r.Findings | Where-Object Code -EQ 'persona_missing').Count | Should -Be 1
        $r.Findings.Path | Should -Not -Contain $script:Pack
    }

    It 'reports a malformed node id and category mismatch' {
        $manifest = Get-Content -Raw -LiteralPath (Join-Path $script:Pack 'topic.json') | ConvertFrom-Json
        $path = Join-Path $script:Pack 'taxonomy' 'data' $manifest.camps[0].taxonomyFile
        $camp = Get-Content -Raw -LiteralPath $path | ConvertFrom-Json
        $camp.nodes[0].id = 'wrong-id'
        $camp.nodes[1].category = 'Intentions'
        $camp | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $path
        $r = Test-TopicPack -Path $script:Pack
        @($r.Findings | Where-Object Code -EQ 'node_id_invalid').Count | Should -BeGreaterThan 0
        @($r.Findings | Where-Object Code -EQ 'node_category_mismatch').Count | Should -BeGreaterThan 0
    }

    It 'reports stale and missing derived indexes with repair commands' {
        $summary = Join-Path $script:Pack 'summaries' 'doc-1.json'
        Add-Content -LiteralPath $summary -Value ' '
        $docDir = Join-Path $script:Pack 'sources' 'doc-2'
        New-Item -ItemType Directory -Path $docDir -Force | Out-Null
        @{ id = 'doc-2'; title = 'Second source' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $docDir 'metadata.json')
        & (Get-Module RosettaStone) { param($P) Save-RSPackCommit -Path $P -Files @('doc-2/metadata.json') -Message 'second source' } (Join-Path $script:Pack 'sources') | Out-Null
        $r = Test-TopicPack -Path $script:Pack
        @($r.Findings | Where-Object Code -EQ 'source_index_stale').Count | Should -Be 1
        @($r.Findings | Where-Object Code -EQ 'sources_index_stale').Count | Should -Be 1
        @($r.Findings.Message | Where-Object { $_ -match 'Build-NodeSourceIndex' }).Count | Should -BeGreaterThan 0
        @($r.Findings.Message | Where-Object { $_ -match 'Export-SourcesIndex' }).Count | Should -BeGreaterThan 0
    }

    It 'asks for a citation total in every index but the built-in AI topic''s' {
        $indexPath = Join-Path $script:Pack 'taxonomy' 'data' 'source_index.json'
        $index = Get-Content -Raw -LiteralPath $indexPath | ConvertFrom-Json
        $index.totals.byLinkSource.PSObject.Properties.Remove('citation')
        $index | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $indexPath
        @((Test-TopicPack -Path $script:Pack).Findings | Where-Object Code -EQ 'source_index_citation_total').Count | Should -Be 1

        $manifestPath = Join-Path $script:Pack 'topic.json'
        $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
        $manifest.topic.id = 'ai-policy'
        $manifest | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $manifestPath
        @((Test-TopicPack -Path $script:Pack).Findings | Where-Object Code -EQ 'source_index_citation_total').Count | Should -Be 0
    }

    It 'requires both indexes when sources exist' {
        $tax = Join-Path $script:Pack 'taxonomy' 'data'
        Remove-Item -LiteralPath (Join-Path $tax 'source_index.json') -Force
        Remove-Item -LiteralPath (Join-Path $tax 'sources-index.json') -Force
        $r = Test-TopicPack -Path $script:Pack
        @($r.Findings | Where-Object Code -EQ 'source_index_missing').Count | Should -Be 1
        @($r.Findings | Where-Object Code -EQ 'sources_index_missing').Count | Should -Be 1
    }

    It 'refuses a file over GitHub''s 100 MB limit without reading it' {
        $large = Join-Path $script:Pack 'large.bin'
        $stream = [System.IO.File]::Create($large)
        try { $stream.SetLength(100MB + 1) } finally { $stream.Dispose() }
        $r = Test-TopicPack -Path $script:Pack
        @($r.Findings | Where-Object Code -EQ 'file_too_large').Count | Should -Be 1
        $r.Findings[0].Path | Should -Be 'large.bin'
    }

    It 'refuses private sources tracked now or anywhere in pack history' {
        $private = Join-Path $script:Pack 'sources' 'private.md'
        'do not publish' | Set-Content -LiteralPath $private
        $sourcesGit = Join-Path $script:Pack 'sources' '.git'
        $hiddenGit = Join-Path $script:Pack 'sources' '.git-disabled'
        Rename-Item -LiteralPath $sourcesGit -NewName '.git-disabled'
        try {
            $null = RosettaStone\Invoke-RSTopicGit -Path $script:Pack -Arguments @('add', '-f', '--', 'sources/private.md')
            $null = RosettaStone\Invoke-RSTopicGit -Path $script:Pack -Arguments @('-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', 'tracked private source', '--', 'sources/private.md')
        }
        finally { Rename-Item -LiteralPath $hiddenGit -NewName '.git' }
        $r = Test-TopicPack -Path $script:Pack
        @($r.Findings | Where-Object Code -EQ 'sources_in_pack_history').Count | Should -Be 1
        $r.Findings[0].Message | Should -Match 'history keeps them'
        $r.Findings[0].Message | Should -Match 'sources/private.md'
    }

    It 'uses full history for private sources and fails closed when that git check fails' {
        Mock -ModuleName AITriad Invoke-TopicPackGit {
            param($Directory, $Arguments)
            if ($Arguments[0] -eq 'log') {
                $script:HistoryArgs = $Arguments
                return [pscustomobject]@{ ExitCode = 0; Output = @('sources/only-in-history.md'); Refused = $false }
            }
            [pscustomobject]@{ ExitCode = 0; Output = @(); Refused = $false }
        }
        $r = Test-TopicPack -Path $script:Pack
        @($r.Findings | Where-Object Code -EQ 'sources_in_pack_history').Count | Should -Be 1
        @($script:HistoryArgs) -contains '--full-history' | Should -BeTrue
    }

    It 'does not pass the sources-history check when git fails' {
        Mock -ModuleName AITriad Invoke-TopicPackGit { [pscustomobject]@{ ExitCode = 128; Output = @(); Refused = $false } }
        $r = Test-TopicPack -Path $script:Pack
        @($r.Findings | Where-Object Code -EQ 'sources_history_unverifiable').Count | Should -BeGreaterThan 0
    }

    It 'does not run a folder program during the history check' {
        $root = Join-Path $TestDrive 'program-config'
        New-Item -ItemType Directory -Path (Join-Path $root 'sources') -Force | Out-Null
        & git -C $root init --quiet
        & git -C $root config user.email 'fixture@example.com'
        & git -C $root config user.name 'Fixture'
        & git -C $root config commit.gpgsign false
        $marker = Join-Path $TestDrive 'fsmonitor-ran'
        & git -C $root config core.fsmonitor "pwsh -NoProfile -Command Set-Content -LiteralPath '$marker' -Value planted"
        $r = Test-TopicPack -Path $root
        Test-Path -LiteralPath $marker | Should -BeFalse
    }

    It 'treats a shallow clone as unable to verify sources history' {
        Mock -ModuleName AITriad Invoke-TopicPackGit {
            if ($Arguments[0] -eq 'rev-parse' -and $Arguments[1] -eq '--is-shallow-repository') {
                return [pscustomobject]@{ ExitCode = 0; Output = @('true'); Refused = $false }
            }
            [pscustomobject]@{ ExitCode = 0; Output = @(); Refused = $false }
        }
        $r = Test-TopicPack -Path $script:Pack
        @($r.Findings | Where-Object Code -EQ 'sources_history_unverifiable').Count | Should -BeGreaterThan 0
    }
}
