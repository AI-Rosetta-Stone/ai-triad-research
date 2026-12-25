#Requires -Version 7.0
# Tag: unit (t/3177): approving a new topic's stages: the issue and the sub-topics, reopening, and flags. No model call.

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

    function script:New-Pack([string]$Leaf) { (New-TopicPack -Path (Join-Path $TestDrive $Leaf) -Name 'Tidal power' 6>$null).Path }
    function script:Set-Issue([string]$Pack, [hashtable]$Over = @{}) {
        $Args_ = @{ Path = $Pack; Issue = 'Should the region build tidal power?'; TopicId = 'tidal-power'; DomainPhrase = 'tidal power'; ScopeIn = @('cost'); ScopeOut = @('nuclear') }
        foreach ($Key in $Over.Keys) { $Args_[$Key] = $Over[$Key] }
        Set-TopicIssue @Args_ 6>$null
    }
    function script:Set-Subtopics([string]$Pack, [object[]]$List) { $List | Set-TopicSubtopic -Path $Pack 6>$null }
    $script:Two = @(
        [pscustomobject]@{ label = 'Cost'; description = 'Who pays.'; tensions = @('now or later') }
        [pscustomobject]@{ label = 'Wildlife'; description = 'Effects on fish.'; tensions = @('local or global') })
}

AfterAll {
    foreach ($Name in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($Name, $script:Saved[$Name]) }
    Exit-IsolatedDataRoot
}

Describe 'Set-TopicIssue' {
    It 'approves stage 1, keeps the manifest values in pending, and commits' {
        $Pack = script:New-Pack 'issue-a'
        $Result = script:Set-Issue $Pack @{ BudgetUsd = 5 }
        $Result.State | Should -Be 'approved'
        $Result.ApprovedBy | Should -Be 'Test Person'
        $Result.Commit | Should -Match '^[0-9a-f]{40}$'
        $Flow = Get-RSTopicFlow -Path $Pack
        $Flow['pending']['topicId'] | Should -Be 'tidal-power'
        $Flow['pending']['domainPhrase'] | Should -Be 'tidal power'
        $Flow['budgetUsd'] | Should -Be 5
        $Flow['stages']['1']['state'] | Should -Be 'approved'
        $Scope = Get-Content -Raw (Join-Path $Pack 'setup' 'scope.json') | ConvertFrom-Json
        $Scope.in | Should -Be 'cost'
        $Scope.PSObject.Properties.Name | Should -Not -Contain 'issue'
    }

    It 'refuses a changed topic id once approved, and an id the site would refuse' {
        $Pack = script:New-Pack 'issue-b'
        { script:Set-Issue $Pack @{ TopicId = 'public' } } | Should -Throw '*cannot be a topic id*'
        $null = script:Set-Issue $Pack
        { script:Set-Issue $Pack @{ TopicId = 'wave-power' } } | Should -Throw '*cannot change*'
    }

    It 'changes the budget alone' {
        $Pack = script:New-Pack 'issue-c'
        (Set-TopicIssue -Path $Pack -BudgetUsd 7.5 6>$null).BudgetUsd | Should -Be 7.5
        (Get-RSTopicFlow -Path $Pack)['budgetUsd'] | Should -Be 7.5
    }

    It 'flags the sub-topics when the issue changes later; -WhatIf lists and saves nothing' {
        $Pack = script:New-Pack 'issue-d'
        $null = script:Set-Issue $Pack
        $null = script:Set-Subtopics $Pack $script:Two
        $Before = (Get-RSTopicFlow -Path $Pack)['revision']
        $Preview = script:Set-Issue $Pack @{ Issue = 'Should the coast build tidal power?'; WhatIf = $true }
        $Preview.WouldFlag.Kind | Should -Be 'subtopics'
        (Get-RSTopicFlow -Path $Pack)['revision'] | Should -Be $Before
        (script:Set-Issue $Pack @{ Issue = 'Should the coast build tidal power?' }).Flagged | Should -Be 1
        (Get-RSTopicFlow -Path $Pack)['flagged'][0]['kind'] | Should -Be 'subtopics'
    }

    It 'refuses a save over a draft saved after the one the caller opened' {
        $Pack = script:New-Pack 'issue-e'
        $null = Save-TopicDraft -Path $Pack -Stage 1 -Draft @{ schemaVersion = 1 } 6>$null
        { script:Set-Issue $Pack @{ DraftUpdatedAt = '2020-01-01T00:00:00.000Z' } } | Should -Throw '*somewhere else*'
    }

    It 'refuses while the stage is running' {
        $Pack = script:New-Pack 'issue-f'
        Lock-RSTopicStage -Path $Pack -Stage 1
        try { { script:Set-Issue $Pack } | Should -Throw '*is running*' } finally { Unlock-RSTopicStage -Path $Pack -Stage 1 }
    }
}

Describe 'Set-TopicSubtopic' {
    It 'needs an approved issue' {
        $Pack = script:New-Pack 'sub-a'
        { script:Set-Subtopics $Pack $script:Two } | Should -Throw '*not approved*'
    }

    It 'gives each a stable id that survives a rename' {
        $Pack = script:New-Pack 'sub-b'
        $null = script:Set-Issue $Pack
        (script:Set-Subtopics $Pack $script:Two).State | Should -Be 'approved'
        $File = Join-Path $Pack 'setup' 'subtopics.json'
        $Stored = (Get-Content -Raw $File | ConvertFrom-Json).subtopics
        $Stored.id | Should -Be @('cost', 'wildlife')
        $Stored[0].label = 'Cost to households'
        $null = script:Set-Subtopics $Pack $Stored
        (Get-Content -Raw $File | ConvertFrom-Json).subtopics[0].id | Should -Be 'cost'
    }

    It 'refuses two sub-topics with one label' {
        $Pack = script:New-Pack 'sub-c'
        $null = script:Set-Issue $Pack
        { script:Set-Subtopics $Pack @($script:Two[0], $script:Two[0]) } | Should -Throw '*called*'
    }
}

Describe 'Resolve-TopicFlag' {
    It 'removes one flag, and refuses one that is not there' {
        $Pack = script:New-Pack 'flag-a'
        $null = script:Set-Issue $Pack
        $null = script:Set-Subtopics $Pack $script:Two
        $null = script:Set-Issue $Pack @{ ScopeIn = @('jobs') }
        (Resolve-TopicFlag -Path $Pack -Kind subtopics -Id subtopics 6>$null).Flagged | Should -HaveCount 0
        { Resolve-TopicFlag -Path $Pack -Kind subtopics -Id subtopics 6>$null } | Should -Throw '*Nothing is flagged*'
    }
}
