#Requires -Version 7.0
# Tag: unit (t/3520): one command saves everything changed in a new topic's folder.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1')

    $script:Saved = @{}
    foreach ($Name in 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'AI_TRIAD_DATA_ROOT', 'AI_TRIAD_SOURCES_ROOT') { $script:Saved[$Name] = [Environment]::GetEnvironmentVariable($Name) }
    $script:User = Join-Path $TestDrive 'home'
    $null = New-Item -ItemType Directory -Path $script:User -Force
    [System.IO.File]::WriteAllText((Join-Path $script:User '.gitconfig'), "[user]`n`tname = Test Person`n`temail = test@example.invalid`n")
    $env:HOME = $script:User; $env:USERPROFILE = $script:User; $env:XDG_CONFIG_HOME = $script:User

    function script:Put([string]$Root, [string]$Relative, [string]$Text) {
        $file = Join-Path $Root $Relative
        $null = New-Item -ItemType Directory -Path (Split-Path $file) -Force
        [System.IO.File]::WriteAllText($file, $Text)
    }
    function script:New-Topic([string]$Leaf) { (New-TopicPack -Path (Join-Path $TestDrive $Leaf) -Name 'Tidal power' 6>$null).Path }
    function script:Save([string]$Root) { Save-TopicPack -Path $Root 6>$null 3>$null }
}

AfterAll {
    foreach ($Name in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($Name, $script:Saved[$Name]) }
    InModuleScope AITriad { $script:DataConfig = $null; $script:TopicContextCache = @{}; $script:TopicManifestReadCache = @{}; $script:TaxonomyData = @{} }
    RosettaStone\Use-RSTopic -Clear
    Exit-IsolatedDataRoot
}

Describe 'Save-TopicPack (t/3520)' -Tag 'topic' {
    It 'commits a summary, an edited idea, a debate and a document, naming them, and then has nothing to do' {
        $root = script:New-Topic 'all'
        script:Put $root 'summaries/doc-1.json' '{ "doc_id": "doc-1" }'
        script:Put $root 'taxonomy/skeptic.json' '{ "nodes": [] }'
        script:Put $root 'debates/debate-1.json' '{ "turns": [] }'
        script:Put $root 'sources/doc-1/metadata.json' '{ "id": "doc-1" }'
        script:Put $root 'sources/_index.json' '{}'
        script:Put $root 'data-writes.jsonl' '{}'

        $r = script:Save $root
        $r.Saved | Sort-Object | Should -Be @('debates/debate-1.json', 'sources/doc-1/metadata.json', 'summaries/doc-1.json', 'taxonomy/skeptic.json')
        $r.LeftOut | Should -BeNullOrEmpty
        $r.Commit | Should -Be (git -C $root rev-parse HEAD)
        $r.SourcesCommit | Should -Be (git -C (Join-Path $root 'sources') rev-parse HEAD)
        @(git -C $root ls-files) | Should -Not -Contain 'data-writes.jsonl'
        git -C (Join-Path $root 'sources') remote | Should -BeNullOrEmpty

        $head = git -C $root rev-parse HEAD
        $again = script:Save $root
        $again.Saved | Should -BeNullOrEmpty
        $again.Note | Should -Match 'nothing to save'
        git -C $root rev-parse HEAD | Should -Be $head
    }

    It 'leaves out a planted fake key and a half-written JSON file, names them, and saves the rest' {
        $root = script:New-Topic 'bad'
        $key = 'AIza' + 'Sy' + ('A1b2C3d4' * 4) + 'E'   # made up, built here so no scanner reads it in this file
        script:Put $root 'debates/notes.md' "api key: $key"
        script:Put $root 'summaries/half.json' '{ "doc_id": "half", '
        script:Put $root 'summaries/whole.json' '{ "doc_id": "whole" }'

        $r = script:Save $root
        $r.Saved | Should -Be @('summaries/whole.json')
        $r.LeftOut.Path | Sort-Object | Should -Be @('debates/notes.md', 'summaries/half.json')
        ($r.LeftOut | Where-Object Path -EQ 'summaries/half.json').Reason | Should -Match 'not complete JSON'
        "$($r.LeftOut.Reason)" | Should -Not -Match $key
        @(git -C $root ls-files) | Should -Not -Contain 'debates/notes.md'

        script:Put $root 'summaries/half.json' '{ "doc_id": "half" }'
        (script:Save $root).Saved | Should -Be @('summaries/half.json')
    }

    It 'leaves out a file with a finding after a case-only rename' {
        $root = script:New-Topic 'case'
        script:Put $root 'debates/notes.md' 'nothing yet'
        $null = script:Save $root
        $head = git -C $root rev-parse HEAD
        Rename-Item (Join-Path $root 'debates' 'notes.md') 'Notes.md'
        script:Put $root 'debates/Notes.md' ('api key: ' + 'AIza' + 'Sy' + ('A1b2C3d4' * 4) + 'E')

        $r = script:Save $root
        $r.Saved | Should -BeNullOrEmpty
        @($r.LeftOut).Count | Should -Be 1
        git -C $root rev-parse HEAD | Should -Be $head
    }

    It 'saves an 11 MB debate, leaves one with a key out, and leaves out any file over 100 MB' {
        $root = script:New-Topic 'big'
        $text = "a line of debate`n" * 700000
        script:Put $root 'debates/clean.md' $text
        script:Put $root 'debates/keyed.md' ($text + 'api key: ' + 'AIza' + 'Sy' + ('A1b2C3d4' * 4) + 'E')
        $stream = [System.IO.File]::Create((Join-Path $root 'debates' 'video.mp4'))
        try { $stream.SetLength(100MB + 1) } finally { $stream.Dispose() }

        $r = script:Save $root
        $r.Saved | Should -Be @('debates/clean.md')
        $r.LeftOut.Path | Sort-Object | Should -Be @('debates/keyed.md', 'debates/video.mp4')
        ($r.LeftOut | Where-Object Path -EQ 'debates/video.mp4').Reason | Should -Match 'over 100 MB'
    }

    It 'saves nothing when a key is found in a file that matches no changed one' {
        $root = script:New-Topic 'unmatched'
        script:Put $root 'debates/notes.md' 'some notes'
        $head = git -C $root rev-parse HEAD
        Mock -ModuleName AITriad Test-RSTopicChange {
            [pscustomobject]@{ Findings = @([pscustomobject]@{ Severity = 'error'; Code = 'secret_token'; Path = 'elsewhere.md:1'; Message = 'made up' }) }
        }
        { script:Save $root } | Should -Throw '*matches no changed file*'
        git -C $root rev-parse HEAD | Should -Be $head
    }

    It 'records deleted files by name, and saves nothing when more than 10 are gone' {
        $root = script:New-Topic 'deleted'
        foreach ($n in 1..14) { script:Put $root "debates/d$n.json" '{}' }
        $null = script:Save $root

        Remove-Item (Join-Path $root 'debates' 'd1.json'), (Join-Path $root 'debates' 'd2.json')
        $r = script:Save $root
        $r.Deleted | Sort-Object | Should -Be @('debates/d1.json', 'debates/d2.json')
        @(git -C $root ls-files 'debates/d1.json') | Should -BeNullOrEmpty

        foreach ($n in 3..13) { Remove-Item (Join-Path $root 'debates' "d$n.json") }
        script:Put $root 'summaries/new.json' '{}'
        $head = git -C $root rev-parse HEAD
        { script:Save $root } | Should -Throw '*11 saved files are gone*Nothing was saved*'
        git -C $root rev-parse HEAD | Should -Be $head
    }

    It 'refuses while a setup step is running, and holds no lock afterwards' {
        $root = script:New-Topic 'busy'
        script:Put $root 'summaries/doc-1.json' '{}'
        Lock-RSTopicStage -Path $root -Stage 4
        try { { script:Save $root } | Should -Throw '*already running*' } finally { Unlock-RSTopicStage -Path $root -Stage 4 }
        (script:Save $root).Saved | Should -Be @('summaries/doc-1.json')
        @(Get-ChildItem (Join-Path $root 'setup') -Filter '*.lock') | Should -BeNullOrEmpty
    }

    It 'commits nothing with -WhatIf, and refuses a folder that setup did not make' {
        $root = script:New-Topic 'whatif'
        script:Put $root 'summaries/doc-1.json' '{}'
        $head = git -C $root rev-parse HEAD
        $said = Save-TopicPack -Path $root -WhatIf *>&1 | Out-String
        $said | Should -Not -Match 'Retrieve the value'
        (Save-TopicPack -Path $root -WhatIf 6>$null).Saved | Should -BeNullOrEmpty
        git -C $root rev-parse HEAD | Should -Be $head
        { script:Save $script:IsoRoot } | Should -Throw '*not a topic made by setup*'
    }
}
