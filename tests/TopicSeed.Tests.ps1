#Requires -Version 7.0
# Tag: unit (t/3178): drafting a new topic's first ideas and deciding them. The model is stubbed; lib/debate/newTopic has its own tests.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    $script:Repo = Split-Path $PSScriptRoot -Parent
    Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    Import-Module (Join-Path $script:Repo 'scripts' 'RosettaStone' 'RosettaStone.psd1')

    $script:Saved = @{}
    foreach ($Name in 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME') { $script:Saved[$Name] = [Environment]::GetEnvironmentVariable($Name) }
    $script:User = Join-Path $TestDrive 'home'
    $null = New-Item -ItemType Directory -Path $script:User -Force
    [System.IO.File]::WriteAllText((Join-Path $script:User '.gitconfig'), "[user]`n`tname = Test Person`n`temail = test@example.invalid`n")
    $env:HOME = $script:User; $env:USERPROFILE = $script:User; $env:XDG_CONFIG_HOME = $script:User

    Mock -ModuleName AITriad Invoke-TopicStepCli {
        if ($PlanOnly) { return @([pscustomobject]@{ part = $Part; model = $Model; inputTokens = 1000; expectedOutputTokens = 500; maxOutputTokens = 4000 }) }
        $Items = if ($Part -eq 'situations') {
            foreach ($N in 1..10) { [pscustomobject]@{ action = 'NEW'; pov = 'situations'; label = "Situation $N"; description = 'A situation concept that x.'; rationale = 'r'; subtopics = @('cost'); interpretations = [pscustomobject]@{ builder = 'yes'; guardian = 'no'; doubter = 'unsure' }; origin = 'seed'; target_node_id = $null; evidence_doc_ids = @(); evidence_count = 0 } }
        }
        else {
            foreach ($Category in 'Beliefs', 'Desires', 'Intentions') { foreach ($N in 1..5) { [pscustomobject]@{ action = 'NEW'; pov = $Part; category = $Category; label = "$Part $Category $N"; description = 'd'; rationale = 'r'; subtopics = @('cost'); origin = 'seed'; target_node_id = $null; evidence_doc_ids = @(); evidence_count = 0 } } }
        }
        [pscustomobject]@{ ok = $true; result = [pscustomobject]@{ proposals = @($Items) }; calls = @([pscustomobject]@{ part = $Part; model = $Model; inputTokens = 1000; outputTokens = 500 }) }
    }
    Mock -ModuleName AITriad Update-TaxEmbeddings { if ($global:SeedNoPython) { throw 'Python not found' } }
    Mock -ModuleName AITriad New-SituationNode { throw 'a model call' }
    Mock -ModuleName AITriad Set-NodeAphorism { throw 'a model call' }

    function script:New-SeedPack([string]$Leaf) {
        $Pack = (New-TopicPack -Path (Join-Path $TestDrive $Leaf) -Name 'Tidal power' 6>$null).Path
        $null = Set-TopicIssue -Path $Pack -Issue 'Should we?' -TopicId tidal-power -DomainPhrase tidal 6>$null
        $null = Set-TopicSubtopic -Path $Pack 6>$null -Subtopic @(
            [pscustomobject]@{ label = 'Cost'; description = 'a'; tensions = @('t') }, [pscustomobject]@{ label = 'Wildlife'; description = 'b'; tensions = @('t') })
        $null = Set-TopicCamp -Path $Pack 6>$null -Camp @(
            [pscustomobject]@{ key = 'builder'; prefix = 'bld'; label = 'Builder'; role = 'for'; description = 'Build.'; proponents = @('engineers') }
            [pscustomobject]@{ key = 'guardian'; prefix = 'grd'; label = 'Guardian'; role = 'against'; description = 'Guard.'; proponents = @() }
            [pscustomobject]@{ key = 'doubter'; prefix = 'dbt'; label = 'Doubter'; role = 'skeptic'; description = 'Doubt.'; proponents = @() })
        $Pack
    }
    function script:Get-Nodes([string]$Pack, [string]$File) { @((Get-Content -Raw (Join-Path $Pack 'taxonomy' $File) | ConvertFrom-Json).nodes) }
}

AfterAll {
    foreach ($Name in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($Name, $script:Saved[$Name]) }
    Remove-Variable -Name SeedNoPython -Scope Global -ErrorAction SilentlyContinue
    Remove-Module RosettaStone -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'New-TopicSeed and its approval (t/3178)' {
    BeforeAll {
        $global:SeedNoPython = $false
        $script:Pack = script:New-SeedPack 'seed-a'
        $script:PriorRoot = $env:AI_TRIAD_DATA_ROOT
        $null = Use-TopicPack -Path $script:Pack 6>$null
    }
    AfterAll { $env:AI_TRIAD_DATA_ROOT = $script:PriorRoot; InModuleScope AITriad { Initialize-DataConfig -Force } }

    It '-WhatIf prices four calls and writes nothing' {
        (New-TopicSeed -Path $script:Pack -WhatIf).Parts.Count | Should -Be 4
        Test-Path (Join-Path $script:Pack 'taxonomy' 'proposals') | Should -BeFalse
    }

    It 'drafts 45 ideas and ten situations with their ids, and leaves the taxonomy empty' {
        $script:Seed = New-TopicSeed -Path $script:Pack
        $script:Seed.status | Should -Be 'Completed'
        $script:Seed.result.ids.Count | Should -Be 55
        $script:Seed.result.ids | Should -Contain 'bld-beliefs-005'
        $script:Seed.result.ids | Should -Contain 'sit-010'
        @(script:Get-Nodes $script:Pack 'builder.json').Count | Should -Be 0
    }

    It 'refuses a proposal file from outside the topic' {
        $Other = Join-Path $TestDrive 'elsewhere.json'
        Copy-Item $script:Seed.result.proposalFile $Other
        { Approve-TaxonomyProposal -Path $Other -ApproveAll 6>$null } | Should -Throw '*not inside the open topic*'
    }

    It 'applies every decision with no model call, and keeps stage 4 open while the embeddings cannot be built' {
        $global:SeedNoPython = $true
        Approve-TaxonomyProposal -Path $script:Seed.result.proposalFile -Index 0 -Reject 6>$null 3>$null
        Approve-TaxonomyProposal -Path $script:Seed.result.proposalFile -ApproveAll 6>$null 3>$null
        @(script:Get-Nodes $script:Pack 'builder.json').Count | Should -Be 14
        @(script:Get-Nodes $script:Pack 'guardian.json').Count | Should -Be 15
        @(script:Get-Nodes $script:Pack 'situations.json').Count | Should -Be 10
        $Builder = Get-Content -Raw (Join-Path $script:Pack 'taxonomy' 'builder.json') | ConvertFrom-Json
        $Manifest = Get-Content -Raw (Join-Path $script:Pack 'topic.json') | ConvertFrom-Json
        $Builder.pov | Should -BeExactly 'builder'
        $Builder.color_hex | Should -BeExactly ($Manifest.camps | Where-Object key -EQ 'builder').color
        $Builder.color_hex | Should -Match '^#[0-9A-Fa-f]{6}$'
        $Builder._doc | Should -Not -BeNullOrEmpty
        (Get-Content -Raw (Join-Path $script:Pack 'taxonomy' 'situations.json') | ConvertFrom-Json)._doc | Should -Not -BeNullOrEmpty
        $Situation = @(script:Get-Nodes $script:Pack 'situations.json')[0]
        $Situation.origin | Should -Be 'seed'
        $Situation.interpretations.guardian | Should -Be 'no'
        (Get-RSTopicFlow -Path $script:Pack)['stages']['4']['state'] | Should -Not -Be 'approved'
    }

    It 'approves stage 4 once the embeddings are built, and commits' {
        $global:SeedNoPython = $false
        Approve-TaxonomyProposal -Path $script:Seed.result.proposalFile -ApproveAll 6>$null
        (Get-RSTopicFlow -Path $script:Pack)['stages']['4']['state'] | Should -Be 'approved'
        git -C $script:Pack status --porcelain -- taxonomy | Should -BeNullOrEmpty
    }

    It 'gives a second draft fresh ids' {
        $Again = New-TopicSeed -Path $script:Pack -Camp builder
        $Again.result.ids | Should -Contain 'bld-beliefs-006'
        @(script:Get-Nodes $script:Pack 'builder.json').Count | Should -Be 14
        $script:Again = $Again
    }

    It 'commits each decision on a second batch, and rebuilds the embeddings once, at the end' {
        $File = $script:Again.result.proposalFile
        $Count = @((Get-Content -Raw $File | ConvertFrom-Json).proposals).Count
        Mock Update-TaxEmbeddings -ModuleName AITriad { }
        foreach ($Index in 0..($Count - 1)) {
            Approve-TaxonomyProposal -Path $File -Index $Index -Approve 6>$null 3>&1 | Should -BeNullOrEmpty
            git -C $script:Pack status --porcelain -- taxonomy setup | Should -BeNullOrEmpty
        }
        @(script:Get-Nodes $script:Pack 'builder.json').Count | Should -BeGreaterThan 14
        Should -Invoke Update-TaxEmbeddings -ModuleName AITriad -Times 1 -Exactly
    }

    It 'approves a fourth camp while the situations have no reading for it yet (t/3301)' {
        $Camps = @((Get-Content -Raw (Join-Path $script:Pack 'topic.json') | ConvertFrom-Json).camps | ForEach-Object {
                $Of = Get-Content -Raw (Join-Path $script:Pack 'camps' "$($_.key).profile.json") | ConvertFrom-Json
                [pscustomobject]@{ key = $_.key; prefix = $_.prefix; label = $_.label; role = $_.role; description = $_.description; proponents = @($Of.proponents) } })
        $Fourth = [pscustomobject]@{ key = 'trader'; prefix = 'trd'; label = 'Trader'; role = 'other'; description = 'Sell the power.'; proponents = @() }
        try { $null = Set-TopicCamp -Path $script:Pack -Camp ($Camps + $Fourth) 6>$null 3>$null } catch { Write-Host "TRACE $($_.ScriptStackTrace)"; throw }
        git -C $script:Pack status --porcelain -- topic.json setup | Should -BeNullOrEmpty
    }
}
