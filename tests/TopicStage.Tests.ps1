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

Describe 'saving a stage after an AI suggestion (t/3184)' {
    It 'is not refused when -DraftUpdatedAt is not passed, and still is when the draft was not seen' {
        $Pack = script:New-Pack 'suggested-a'
        InModuleScope AITriad -Parameters @{ P = $Pack } { RosettaStone\Set-RSTopicStepRecord -Path $P -Stage 1 -Suggested @{ result = 'x' } }
        { script:Set-Issue $Pack @{ DraftUpdatedAt = '' } } | Should -Throw '*somewhere else*'
        (script:Set-Issue $Pack).State | Should -Be 'approved'
    }
}

Describe 'a stage approval whose commit is refused (t/3301)' {
    It 'says which commands finish the commit, and they do' {
        $Pack = script:New-Pack 'refused-a'
        $null = script:Set-Issue $Pack
        $Bad = @([pscustomobject]@{ label = 'Cost'; description = 'Key sk-abcdefghijklmnopqrstuvwxyz pays.'; tensions = @('now or later') }, $script:Two[1])
        $Message = try { $null = script:Set-Subtopics $Pack $Bad } catch { $_.Exception.Message }
        $Message | Should -Match 'setup/subtopics\.json'
        $Commands = @([regex]::Matches($Message, "git -c core\.hooksPath[^\r\n]*") | ForEach-Object { $_.Value.TrimEnd() })
        $Commands.Count | Should -Be 2
        $File = Join-Path $Pack 'setup' 'subtopics.json'
        (Get-Content -Raw -LiteralPath $File).Replace('sk-abcdefghijklmnopqrstuvwxyz', 'the household') | Set-Content -LiteralPath $File -NoNewline
        foreach ($Command in $Commands) { Invoke-Expression $Command 3>$null 6>$null }
        git -C $Pack status --porcelain -- setup topic.json | Should -BeNullOrEmpty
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

    It 'cuts a generated sub-topic id at a hyphen instead of mid-word (t/3383)' {
        $Pack = script:New-Pack 'sub-e'
        $null = script:Set-Issue $Pack
        $Label = 'alpha beta gamma delta epsilon zeta theta eta'
        $null = script:Set-Subtopics $Pack @([pscustomobject]@{ label = $Label; description = 'Long label' })
        $Stored = (Get-Content -Raw (Join-Path $Pack 'setup' 'subtopics.json') | ConvertFrom-Json).subtopics[0]
        $Stored.id | Should -Be 'alpha-beta-gamma-delta-epsilon-zeta'
        $Stored.id.Length | Should -BeLessThan 41
        $Stored.id | Should -Not -Match 'theta$|thet$'
    }

    It 'keeps a word that ends exactly at character 40 (Quality follow-up)' {
        $Pack = script:New-Pack 'sub-boundary'
        $null = script:Set-Issue $Pack
        $Label = 'alpha beta gamma delta epsilon zet theta eta'
        $null = script:Set-Subtopics $Pack @([pscustomobject]@{ label = $Label; description = 'Boundary' })
        $Stored = (Get-Content -Raw (Join-Path $Pack 'setup' 'subtopics.json') | ConvertFrom-Json).subtopics[0]
        $Stored.id | Should -Be 'alpha-beta-gamma-delta-epsilon-zet-theta'
        $Stored.id.Length | Should -Be 40
    }

    It 'keeps a long single word at 40 and disambiguates labels sharing a hyphenated prefix' {
        $Pack = script:New-Pack 'sub-f'
        $null = script:Set-Issue $Pack
        $LongWord = ('a' * 80)
        $null = script:Set-Subtopics $Pack @([pscustomobject]@{ label = $LongWord; description = 'One word' })
        $One = (Get-Content -Raw (Join-Path $Pack 'setup' 'subtopics.json') | ConvertFrom-Json).subtopics[0]
        $One.id | Should -Be ('a' * 40)
        $null = script:Set-Subtopics $Pack @(
            [pscustomobject]@{ label = 'alpha beta gamma delta epsilon zeta theta one'; description = 'First' },
            [pscustomobject]@{ label = 'alpha beta gamma delta epsilon zeta theta two'; description = 'Second' })
        $Both = @(Get-Content -Raw (Join-Path $Pack 'setup' 'subtopics.json') | ConvertFrom-Json).subtopics
        $Both[0].id | Should -Be 'alpha-beta-gamma-delta-epsilon-zeta'
        $Both[1].id | Should -Be 'alpha-beta-gamma-delta-epsilon-zeta-2'
    }

    It 'takes hashtables with no tensions' {
        $Pack = script:New-Pack 'sub-d'
        $null = script:Set-Issue $Pack
        (script:Set-Subtopics $Pack @(@{ label = 'Cost'; description = 'Who pays.' })).State | Should -Be 'approved'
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

Describe 'Set-TopicCamp' {
    BeforeAll {
        function script:Camp($Key, $Prefix, $Label, $Role, $Text) {
            [pscustomobject]@{ key = $Key; prefix = $Prefix; label = $Label; role = $Role; description = $Text; proponents = @('coastal councils') }
        }
        $script:Three = @(
            (script:Camp 'builder' 'bld' 'Builder' 'for' 'Wants turbines in the water soon')
            (script:Camp 'steward' 'stw' 'Steward' 'against' 'Wants fisheries protected first')
            (script:Camp 'witness' 'wit' 'Witness' 'skeptic' 'Wants measured output before committing'))
        function script:New-ToStage2([string]$Leaf) {
            $Pack = script:New-Pack $Leaf
            $null = script:Set-Issue $Pack
            $null = script:Set-Subtopics $Pack $script:Two
            $Pack
        }
    }

    It 'writes a topic.json that both languages accept, profiles with palette colours, and drops pending' {
        $Pack = script:New-ToStage2 'camp-a'
        (($script:Three | Set-TopicCamp -Path $Pack 6>$null)).State | Should -Be 'approved'
        $Manifest = Get-Content -Raw (Join-Path $Pack 'topic.json') | ConvertFrom-Json -AsHashtable
        (Test-RSTopicManifest -Manifest $Manifest).Ok | Should -BeTrue
        $Manifest['topic']['id'] | Should -Be 'tidal-power'
        $Manifest['topic']['subtopics'] | Should -Be @('Cost', 'Wildlife')
        @($Manifest['camps'] | ForEach-Object { $_['slot'] }) | Should -Be @('orange', 'blue', 'purple')
        $Manifest['camps'][0]['color'] | Should -Be '#b84e13'
        (Get-Content -Raw (Join-Path $Pack 'camps' 'builder.profile.json') | ConvertFrom-Json).proponents | Should -Be 'coastal councils'
        (Get-RSTopicFlow -Path $Pack).Contains('pending') | Should -BeFalse
        (Get-RSTopicPack -Path $Pack).State | Should -Be 'Ready'
        $Schema = Join-Path $script:Repo 'taxonomy' 'schemas' 'topic.schema.json'
        Test-Json -Json (Get-Content -Raw (Join-Path $Pack 'topic.json')) -SchemaFile $Schema | Should -BeTrue
    }

    It 'keeps a key and prefix that a node uses, and flags that camp when its description changes' {
        $Pack = script:New-ToStage2 'camp-b'
        $null = $script:Three | Set-TopicCamp -Path $Pack 6>$null
        $Dir = Join-Path $Pack 'taxonomy'
        Set-Content (Join-Path $Dir 'builder.json') '{"nodes":[{"id":"bld-desires-001","origin":"seed"},{"id":"bld-desires-002","origin":"person"}]}'
        Set-Content (Join-Path $Pack 'personas' 'builder.soul.json') '{}'
        $Renamed = @((script:Camp 'maker' 'mkr' 'Maker' 'for' 'x'), $script:Three[1], $script:Three[2])
        { $Renamed | Set-TopicCamp -Path $Pack 6>$null } | Should -Throw '*has nodes*'
        $Edited = @((script:Camp 'builder' 'bld' 'Builder' 'for' 'Wants turbines now'), $script:Three[1], $script:Three[2])
        $Preview = $Edited | Set-TopicCamp -Path $Pack -WhatIf 6>$null
        @($Preview.WouldFlag.Kind) | Should -Be @('persona', 'node')
        (Get-Content -Raw (Join-Path $Pack 'topic.json')) | Should -Not -Match 'turbines now'
        $null = $Edited | Set-TopicCamp -Path $Pack 6>$null
        @((Get-RSTopicFlow -Path $Pack)['flagged'] | ForEach-Object { $_['id'] }) | Should -Be @('builder', 'bld-desires-001')
    }

    It 'refuses a set of camps the manifest rules refuse' {
        $Pack = script:New-ToStage2 'camp-c'
        { @($script:Three[0]) | Set-TopicCamp -Path $Pack 6>$null } | Should -Throw '*cannot be saved*'
        Test-Path (Join-Path $Pack 'topic.json') | Should -BeFalse
    }
}
