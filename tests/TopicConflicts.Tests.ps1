#Requires -Modules Pester

# t/3185: a new topic keeps its conflicts in the one conflicts/conflicts.json that the site and debates read.

BeforeAll {
    $script:Module = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $script:Module -Force 3>$null
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force
    $script:Old = $env:AI_TRIAD_DATA_ROOT

    function Add-TestClaim {
        param([string]$Dir, [string]$DocId, [string]$Claim, [string]$HintId)
        & (Get-Module AITriad) {
            param($Dir, $DocId, $Claim, $HintId)
            $Summary = [pscustomobject]@{ factual_claims = @([pscustomobject]@{
                        claim = $Claim; claim_label = 'Label'; doc_position = 'disputes'; potential_conflict_id = $HintId; linked_taxonomy_nodes = @('acc-beliefs-001') }) }
            Invoke-POVSummaryConflictDetection -SummaryObject $Summary -FactualClaimCount 1 -DocId $DocId -ConflictsDir $Dir
        } $Dir $DocId $Claim $HintId 6>$null 3>$null
    }
}

AfterAll {
    $env:AI_TRIAD_DATA_ROOT = $script:Old
    Remove-Module AITriad, RosettaStone -Force -ErrorAction SilentlyContinue
}

Describe 'conflicts of a new topic' {
    BeforeEach {
        $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) "conflicts-$([guid]::NewGuid().ToString('N'))"
        $null = New-TopicPack -Path $script:Root -Name 'Conflicts' 6>$null
        Use-TopicPack -Path $script:Root 6>$null | Out-Null
        $script:Dir = Join-Path $script:Root 'conflicts'
        $script:File = Join-Path $script:Dir 'conflicts.json'
    }
    AfterEach {
        if (Test-Path $script:Root) { Remove-Item -LiteralPath $script:Root -Recurse -Force }
    }

    It 'writes one file, adds a second document to the same entry and skips a repeat' {
        Add-TestClaim -Dir $script:Dir -DocId 'doc-one' -Claim 'Wind power is cheap' -HintId 'conflict-wind'
        Add-TestClaim -Dir $script:Dir -DocId 'doc-two' -Claim 'Wind power is dear' -HintId 'conflict-wind'
        Add-TestClaim -Dir $script:Dir -DocId 'doc-two' -Claim 'Wind power is dear' -HintId 'conflict-wind'
        Add-TestClaim -Dir $script:Dir -DocId 'doc-one' -Claim 'Solar output doubles yearly' -HintId $null
        $store = Get-Content -Raw $script:File | ConvertFrom-Json
        $store.conflict_count | Should -Be 2
        @($store.conflicts[0].instances).doc_id | Should -Be @('doc-one', 'doc-two')
        @(Get-ChildItem $script:Dir -Filter *.json -File).Name | Should -Be @('conflicts.json')
    }

    It 'is read by the conflict commands' {
        Add-TestClaim -Dir $script:Dir -DocId 'doc-one' -Claim 'Wind power is cheap' -HintId 'conflict-wind'
        $records = @(& (Get-Module AITriad) { param($D) Get-AITriadConflictRecord -ConflictsDir $D } $script:Dir)
        $records.Name | Should -Be 'conflict-wind'
        @(& (Get-Module AITriad) { param($D) Get-TaxonomyBaselineConflicts -ConflictsDir $D } $script:Dir).claim_id | Should -Be 'conflict-wind'
        (Get-ConflictEvolution -Id 'conflict-wind' *>&1 | Out-String) | Should -Match 'Analyzing 1 conflict'
    }

    It 'loses nothing when two writers run at once' {
        1..2 | ForEach-Object -Parallel {
            $env:AI_TRIAD_DATA_ROOT = $using:Root
            Import-Module $using:Module -Force 3>$null
            $writer = $_
            & (Get-Module AITriad) {
                param($Dir, $Writer)
                foreach ($n in 1..15) {
                    Update-AITriadConflictStore -ConflictsDir $Dir -Change { param($C) $C.Add([ordered]@{ claim_id = "w$Writer-$n" }); $true }
                }
            } $using:Dir $writer
        } -ThrottleLimit 2
        (Get-Content -Raw $script:File | ConvertFrom-Json).conflict_count | Should -Be 30
    }

    It 'refuses to replace a file it cannot read' {
        Set-Content -LiteralPath $script:File -Value '{ broken'
        { Add-TestClaim -Dir $script:Dir -DocId 'doc-one' -Claim 'A claim' -HintId $null } | Should -Throw '*could not be read*'
        Get-Content -Raw $script:File | Should -Match 'broken'
    }

    It 'logs a batch''s written summaries, once each' {
        $summaries = Join-Path $script:Root 'summaries'
        $null = New-Item -ItemType Directory -Force -Path $summaries
        @{ factual_claims = @(@{ claim = 'Grids are full'; claim_label = 'Grids'; doc_position = 'supports'; potential_conflict_id = 'conflict-grid'; linked_taxonomy_nodes = @() }) } |
            ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $summaries 'doc-one.json')
        $results = @([pscustomobject]@{ Success = $true; DocId = 'doc-one' }, [pscustomobject]@{ Success = $false; DocId = 'doc-bad' })
        foreach ($i in 1..2) {
            & (Get-Module AITriad) { param($R, $S, $C) Invoke-BatchConflictDetection -Result $R -SummariesDir $S -ConflictsDir $C } $results $summaries $script:Dir 6>$null 3>$null
        }
        $store = Get-Content -Raw $script:File | ConvertFrom-Json
        $store.conflict_count | Should -Be 1
        @($store.conflicts[0].instances).Count | Should -Be 1
    }

    It 'refuses the deprecated per-file writer' {
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $script:Root 'summaries')
        Set-Content -LiteralPath (Join-Path $script:Root 'summaries' 'doc-one.json') -Value '{"factual_claims":[]}'
        { Find-Conflict -DocId 'doc-one' 6>$null } | Should -Throw '*deprecated*'
    }
}

Describe 'conflicts of the AI topic' {
    It 'keeps one file per conflict' {
        $root = Join-Path ([System.IO.Path]::GetTempPath()) "conflicts-ai-$([guid]::NewGuid().ToString('N'))"
        $dir = Join-Path $root 'conflicts'
        $null = New-Item -ItemType Directory -Force -Path $dir
        $env:AI_TRIAD_DATA_ROOT = $root
        try {
            Import-Module $script:Module -Force 3>$null
            Add-TestClaim -Dir $dir -DocId 'doc-one' -Claim 'A claim' -HintId 'conflict-ai'
            @(Get-ChildItem $dir -File).Name | Should -Be @('conflict-ai.json')
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force }
    }
}
