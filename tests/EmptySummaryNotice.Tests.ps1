# Tag: summarization (t/3710)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/3710: a summary saved with no key points or no factual claims is listed, by title and with why, at the end
# of every kind of run. No AI call is made.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Snapshot = 'Open models spread quickly across small laboratories. Twelve teams reported the same pattern in the survey.'

    function script:New-Meta([string]$Dir, [string]$Title, [string[]]$Tags) {
        $null = New-Item -ItemType Directory -Force -Path $Dir
        $file = Join-Path $Dir 'metadata.json'
        @{ title = $Title; pov_tags = @($Tags); summary_status = 'pending' } | ConvertTo-Json | Set-Content -LiteralPath $file -Encoding utf8NoBOM
        $file
    }
    function script:New-SummaryJson([object[]]$Safetyist, [object[]]$Claims) {
        @{ pov_summaries = @{ accelerationist = @{ key_points = @() }; safetyist = @{ key_points = @($Safetyist) }; skeptic = @{ key_points = @() } }
            factual_claims = @($Claims); unmapped_concepts = @() } | ConvertTo-Json -Depth 8
    }
    $script:Bridge = @{ taxonomy_node_id = $null; category = 'Beliefs'; point = 'From a safetyist perspective, this matters a great deal for oversight.'; stance = 'aligned' }
    $script:Plain = @{ taxonomy_node_id = $null; category = 'Beliefs'; point = 'Open models spread quickly.'; stance = 'aligned' }
    $script:Claim = @{ claim = 'Twelve teams reported the same pattern.'; claim_label = 'twelve teams'; doc_position = 'supports'; linked_taxonomy_nodes = @() }
    $script:BadFigure = @{ claim = 'Costs fell by 73 percent last year.'; claim_label = 'cost fall'; doc_position = 'supports'; linked_taxonomy_nodes = @() }

    function script:Invoke-Finalize([string]$Id, [string]$Json, [string[]]$Tags) {
        $meta = New-Meta (Join-Path $TestDrive 'sources' $Id) "Title of $Id" $Tags
        $summaries = Join-Path $TestDrive 'summaries'
        $null = New-Item -ItemType Directory -Force -Path $summaries
        $p = @{
            SummaryObject = ($Json | ConvertFrom-Json); ThisDocId = $Id; TaxonomyVersion = 'v'
            Model = 'gemini-3.5-flash-lite'; Temperature = 0.1; Now = '2026-01-02T03:04:05Z'; SummariesDir = $summaries
            Doc = @{ DocId = $Id; PovTags = $Tags; MetaFile = $meta }
            Elapsed = [TimeSpan]::FromSeconds(1); SnapshotText = $script:Snapshot; EnablePolarityGate = $false
        }
        & (Get-Module AITriad) { param($P) $script:ContextRotStages = @(); $script:CachedEmbeddings = $null; Finalize-Summary @P 3>$null 6>$null } $p | Select-Object -Last 1
    }
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'Finalize-Summary marks a saved summary that is missing content (t/3710)' -Tag 'summarization' {
    BeforeEach {
        Mock Invoke-SummaryRetrievalConfidencePass -ModuleName AITriad { }
        Mock Invoke-SummaryPolarityGate -ModuleName AITriad { }
        Mock Invoke-SummaryMechanism5Pass -ModuleName AITriad { }
        Mock Invoke-SummaryExcludesVetoPass -ModuleName AITriad { }
    }

    It 'every key point removed by the filter: saved, and named with the count and the tag as a possible cause' {
        $r = Invoke-Finalize 'filtered-doc' (New-SummaryJson @($script:Bridge) @($script:Claim)) @('situations')
        $r.Success | Should -BeTrue
        Join-Path $TestDrive 'summaries' 'filtered-doc.json' | Should -Exist
        $r.EmptyNotice.Title | Should -BeExactly 'Title of filtered-doc'
        $r.EmptyNotice.NoKeyPoints | Should -BeTrue
        $r.EmptyNotice.NoClaims | Should -BeFalse
        $r.EmptyNotice.Reason | Should -BeExactly "No key points: the filter removed 1 and none are left. Tagged only 'situations'. If it does argue for a camp, correct the tag and summarise it again."
    }

    It 'every claim removed by the claim check: named with the count, and no tag advice' {
        $r = Invoke-Finalize 'claimless-doc' (New-SummaryJson @($script:Plain) @($script:BadFigure)) @('safetyist')
        $r.Success | Should -BeTrue
        $r.EmptyNotice.NoKeyPoints | Should -BeFalse
        $r.EmptyNotice.NoClaims | Should -BeTrue
        $r.EmptyNotice.Reason | Should -BeExactly 'No factual claims: the claim check removed 1 and none are left.'
    }

    It 'nothing returned at all is said as such' {
        $r = Invoke-Finalize 'blank-doc' (New-SummaryJson @() @()) @('safetyist')
        $r.EmptyNotice.Reason | Should -BeExactly 'No key points: none were returned. No factual claims: none were returned.'
    }

    It 'the tag advice is only for a document tagged situations and nothing else' {
        $r = Invoke-Finalize 'two-tag-doc' (New-SummaryJson @() @($script:Claim)) @('situations', 'safetyist')
        $r.EmptyNotice.Reason | Should -Not -Match 'Tagged only'
    }

    It 'a normal document is not marked' {
        $r = Invoke-Finalize 'normal-doc' (New-SummaryJson @($script:Plain) @($script:Claim)) @('safetyist')
        $r.Success | Should -BeTrue
        $r.ContainsKey('EmptyNotice') | Should -BeFalse
    }
}

Describe 'the batch report counts and lists them (t/3710)' -Tag 'summarization' {
    BeforeAll {
        function script:Get-Report([object[]]$Succeeded) {
            InModuleScope AITriad -Parameters @{ S = $Succeeded } {
                param($S)
                (Write-BatchSummaryReport -Succeeded $S -ProcessCount $S.Count -SkipCount 0 -TaxonomyVersion 'v' -Model 'gemini-3.5-flash-lite' 6>&1 | ForEach-Object { "$_" }) -join "`n"
            }
        }
        function script:New-Result([string]$Id, $Notice) {
            $r = @{ Success = $true; DocId = $Id; TotalPoints = 1; FactualCount = 1; UnmappedCount = 0; ElapsedSecs = 1; ChunkCount = 0 }
            if ($Notice) { $r['EmptyNotice'] = $Notice }
            $r
        }
        $script:NoPoints = [pscustomobject]@{ DocId = 'd1'; Title = 'First Title'; NoKeyPoints = $true; NoClaims = $false; Reason = 'REASON ONE' }
        $script:NoClaims = [pscustomobject]@{ DocId = 'd2'; Title = 'Second Title'; NoKeyPoints = $false; NoClaims = $true; Reason = 'REASON TWO' }
    }

    It 'counts each kind apart and lists title, id and reason' {
        $out = Get-Report @((New-Result 'd1' $script:NoPoints), (New-Result 'd2' $script:NoClaims), (New-Result 'ok-doc' $null))
        $out | Should -Match ([regex]::Escape('3 / 3 succeeded (1 without key points, 1 without factual claims)'))
        $out | Should -Match 'SAVED WITHOUT KEY POINTS OR FACTUAL CLAIMS \(2\)'
        $out | Should -Match 'First Title\s+\[d1\]\s+REASON ONE'
        $out | Should -Match 'Second Title\s+\[d2\]\s+REASON TWO'
        $out | Should -Not -Match 'ok-doc'
    }

    It 'adds nothing when every document has both' {
        $out = Get-Report @((New-Result 'ok-doc' $null))
        $out | Should -Match '1 / 1 succeeded(?! \()'
        $out | Should -Not -Match 'SAVED WITHOUT'
    }
}

Describe 'the other ways a summary is run (t/3710)' -Tag 'summarization' {

    It 'Invoke-POVSummary ends with the list' {
        $root = Join-Path $TestDrive 'repo'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $root 'summaries'), (Join-Path $root 'conflicts')
        $null = New-Meta (Join-Path $root 'sources' 'doc-1') 'A Lone Title' @('situations')
        Set-Content -LiteralPath (Join-Path $root 'sources' 'doc-1' 'snapshot.md') -Value $script:Snapshot -Encoding utf8NoBOM
        $lines = InModuleScope AITriad -Parameters @{ Root = $root; Bridge = $script:Bridge; Claim = $script:Claim } {
            param($Root, $Bridge, $Claim)
            Mock Get-POVSummaryPathSet {
                @{ SourcesDir = "$Root/sources"; SummariesDir = "$Root/summaries"; ConflictsDir = "$Root/conflicts"; TaxonomyDir = "$Root"; VersionFile = "$Root/VERSION"
                    SnapshotFile = "$Root/sources/doc-1/snapshot.md"; MetadataFile = "$Root/sources/doc-1/metadata.json"; SummaryFile = "$Root/summaries/doc-1.json" }
            }
            Mock Assert-POVSummaryInput { }
            Mock Resolve-POVSummaryApiKey { 'test-key' }
            Mock Get-POVSummaryTaxonomyVersion { '1.0' }
            Mock Get-TaxonomyNodeIdSet { $s = [System.Collections.Generic.HashSet[string]]::new(); , $s }
            Mock Invoke-POVSummaryConflictDetection { }
            Mock Update-BatchSourceIndex { }
            Mock Update-AITSourceIndex { }
            $script:Lines = [System.Collections.Generic.List[string]]::new()
            Mock Write-Host { $script:Lines.Add("$Object") }
            Mock Invoke-SummaryPipeline {
                [pscustomobject]@{ Success = $true; UsedFire = $false; FireStats = $null; TaxonomyJson = '[]'; MaxTokens = 100; ElapsedSeconds = 1; Backend = 'gemini'; FactualCount = 1; UnmappedCount = 0
                    Summary = [pscustomobject]@{
                        pov_summaries     = [pscustomobject]@{ safetyist = [pscustomobject]@{ key_points = @([pscustomobject]$Bridge) } }
                        factual_claims    = @([pscustomobject]$Claim)
                        unmapped_concepts = @()
                    }
                }
            }
            Invoke-POVSummary -DocId 'doc-1' -RepoRoot $Root -Model 'gemini-3.5-flash-lite' -Force -WarningAction SilentlyContinue -Confirm:$false
            @($script:Lines)
        }
        ($lines[-2..-1] -join "`n") | Should -Match 'A Lone Title\s+\[doc-1\]\s+No key points: the filter removed 1'
    }

    It 'the FIRE batch path puts the notice on its result' {
        $summaries = Join-Path $TestDrive 'fire-summaries'
        $null = New-Item -ItemType Directory -Force -Path $summaries
        $meta = New-Meta (Join-Path $TestDrive 'fire-sources' 'fire-doc') 'Fire Title' @('safetyist')
        $result = InModuleScope AITriad -Parameters @{ Summaries = $summaries; Meta = $meta; Json = (New-SummaryJson @() @($script:Claim)) } {
            param($Summaries, $Meta, $Json)
            $script:FirePath = Join-Path $Summaries 'fire-doc.json'
            $script:FireJson = $Json
            Mock Invoke-POVSummary { Set-Content -LiteralPath $script:FirePath -Value $script:FireJson -Encoding utf8NoBOM }
            Mock Get-RSTopicFlow { $null }
            $results = [System.Collections.Concurrent.ConcurrentBag[object]]::new()
            Invoke-BatchFireSummarySet -Doc @(@{ DocId = 'fire-doc'; MetaFile = $Meta }) -Results $results -AutoFire `
                -SharedParams @{ Model = 'gemini-3.5-flash-lite'; ApiKey = 'k'; Temperature = 0.1; SummariesDir = $Summaries } 6>$null
            @($results)[0]
        }
        $result.Success | Should -BeTrue -Because "$($result.Error)"
        $result.EmptyNotice.Title | Should -BeExactly 'Fire Title'
        $result.EmptyNotice.NoKeyPoints | Should -BeTrue
    }

    It 'Import-AITriadDocument -Inbox repeats the list for all its documents at the end' {
        $sources = Join-Path $TestDrive 'inbox-sources'
        $inbox = Join-Path $sources '_inbox'
        $null = New-Item -ItemType Directory -Force -Path $inbox
        $pad = (1..100 | ForEach-Object { "pad$_" }) -join ' '
        Set-Content -LiteralPath (Join-Path $inbox 'alpha.md') -Value "# Alpha paper`n`nAbout alpha things only. $pad" -Encoding utf8NoBOM
        Set-Content -LiteralPath (Join-Path $inbox 'beta.md') -Value "# Beta paper`n`nAbout beta things only, at length. $pad beta" -Encoding utf8NoBOM
        $lines = InModuleScope AITriad -Parameters @{ Sources = $sources } {
            param($Sources)
            Mock Get-SourcesDir { $Sources }
            Mock Update-AITSourceIndex { }
            Mock Add-ToSummaryQueue { }
            $script:Lines = [System.Collections.Generic.List[string]]::new()
            Mock Write-Host { $script:Lines.Add("$Object") }
            Mock Invoke-BatchSummary {
                Write-BatchSummaryReport -ProcessCount 1 -SkipCount 0 -TaxonomyVersion 'v' -Model 'gemini-3.5-flash-lite' -Succeeded @(@{ Success = $true; DocId = "$DocId"
                        TotalPoints = 0; FactualCount = 0; UnmappedCount = 0; ElapsedSecs = 1; ChunkCount = 0
                        EmptyNotice = [pscustomobject]@{ DocId = "$DocId"; Title = "T-$DocId"; NoKeyPoints = $true; NoClaims = $false; Reason = 'R' } })
            }
            Import-AITriadDocument -Inbox -SkipAiMeta -SkipWayback -NoSummaryQueue -WarningAction SilentlyContinue
            @($script:Lines)
        }
        $headers = @($lines | Where-Object { $_ -match 'SAVED WITHOUT' })
        $headers.Count | Should -Be 3   # one per document's report, then all of them together
        $headers[-1] | Should -Match '\(2\)'
    }
}
