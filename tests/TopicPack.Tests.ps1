#Requires -Version 7.0
# Tag: unit (t/3174): create a topic pack, open it, save a draft, and the two locks of setup/flow.json.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    $script:Repo = Split-Path $PSScriptRoot -Parent
    Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    Import-Module (Join-Path $script:Repo 'scripts' 'RosettaStone' 'RosettaStone.psd1')

    # The test user's git identity is the only git config (HOME carries it past the reader, which clears GIT_*).
    $script:Saved = @{}
    foreach ($Name in 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'AI_TRIAD_DATA_ROOT', 'AI_TRIAD_SOURCES_ROOT') { $script:Saved[$Name] = [Environment]::GetEnvironmentVariable($Name) }
    $script:User = Join-Path $TestDrive 'home'
    $script:Nameless = Join-Path $TestDrive 'home-nameless'
    $null = New-Item -ItemType Directory -Path $script:User, $script:Nameless -Force
    [System.IO.File]::WriteAllText((Join-Path $script:User '.gitconfig'), "[user]`n`tname = Test Person`n`temail = test@example.invalid`n")
    [System.IO.File]::WriteAllText((Join-Path $script:Nameless '.gitconfig'), "[user]`n`tuseConfigOnly = true`n")
    function script:Use-GitHome([string]$Folder) { $env:HOME = $Folder; $env:USERPROFILE = $Folder; $env:XDG_CONFIG_HOME = $Folder }
    script:Use-GitHome $script:User

    function script:New-Pack([string]$Leaf, [string]$Name = 'Tidal power') {
        New-TopicPack -Path (Join-Path $TestDrive $Leaf) -Name $Name 6>$null
    }
}

AfterAll {
    foreach ($Name in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($Name, $script:Saved[$Name]) }
    InModuleScope AITriad { $script:DataConfig = $null; $script:TopicContextCache = @{}; $script:TopicManifestReadCache = @{}; $script:TaxonomyData = @{} }
    RosettaStone\Use-RSTopic -Clear
    Exit-IsolatedDataRoot
}

Describe 'New-TopicPack' {
    It 'creates the folder, the setup file and a first commit, with no hooks' {
        $Pack = script:New-Pack 'new-a'
        $Pack.Commit | Should -Match '^[0-9a-f]{40}$'
        $Flow = Get-RSTopicFlow -Path $Pack.Path
        $Flow['revision'] | Should -Be 0
        $Flow['pending']['name'] | Should -Be 'Tidal power'
        Test-Path (Join-Path $Pack.Path '.git' 'hooks') | Should -BeFalse
        (Get-Content -Raw (Join-Path $Pack.Path 'wording' 'wording.json') | ConvertFrom-Json).wordingFormat | Should -Be 1
        Get-Content -Raw (Join-Path $Pack.Path 'README.md') | Should -Match 'campVoice'
        Get-Content -Raw (Join-Path $Pack.Path 'README.md') | Should -Not -Match 'domainScope' -Because 'that slot is never authored'
    }

    It 'has a committed, empty conflicts file, which the embeddings build requires (t/3380)' {
        $Pack = New-TopicPack -Path (Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))) -Name 'Tidal power' 6>$null
        $Store = Get-Content -Raw -LiteralPath (Join-Path $Pack.Path 'conflicts' 'conflicts.json') | ConvertFrom-Json
        @($Store.conflicts).Count | Should -Be 0
        git -C $Pack.Path ls-files conflicts/conflicts.json | Should -Be 'conflicts/conflicts.json'
    }

    It 'has a committed TAXONOMY_VERSION, which the summarizers require (t/3184)' {
        $Pack = script:New-Pack 'versioned'
        (Get-Content -Raw -LiteralPath (Join-Path $Pack.Path 'TAXONOMY_VERSION')).Trim() | Should -Be '1.0.0'
        git -C $Pack.Path ls-files TAXONOMY_VERSION | Should -Be 'TAXONOMY_VERSION'
    }

    It 'has a committed topic check that matches the reviewed template (t/3301)' {
        $Pack = script:New-Pack 'checked'
        git -C $Pack.Path ls-files .github | Should -Be '.github/workflows/topic-check.yml'
        $Read = { param($File) (Get-Content -Raw -LiteralPath $File) -replace "`r`n", "`n" }
        $Template = & $Read (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'topic-pack' 'topic-check.yml')
        (& $Read (Join-Path $Pack.Path '.github' 'workflows' 'topic-check.yml')) | Should -BeExactly $Template -Because 'the module ships a copy: update scripts/RosettaStone/templates/topic-check.yml with the template'
    }

    It 'ignores the log of writes, so the folder stays clean after a run (t/3481)' {
        $Pack = script:New-Pack 'write-log'
        Set-Content -LiteralPath (Join-Path $Pack.Path 'data-writes.jsonl') -Value '{}'
        git -C $Pack.Path status --porcelain | Should -BeNullOrEmpty
    }

    It 'refuses a folder that already holds something' {
        $Folder = Join-Path $TestDrive 'occupied'
        $null = New-Item -ItemType Directory $Folder
        Set-Content (Join-Path $Folder 'mine.txt') 'x'
        { New-TopicPack -Path $Folder -Name 'x' } | Should -Throw '*not an empty folder*'
        Get-ChildItem $Folder -Force | Should -HaveCount 1
    }

    It 'saves but does not commit when git has no user name, and says so' {
        script:Use-GitHome $script:Nameless
        try {
            $Pack = New-TopicPack -Path (Join-Path $TestDrive 'nameless') -Name 'x' 3>$null
            $Pack.Commit | Should -BeNullOrEmpty
            $Pack.Note | Should -Match 'not committed'
            (RosettaStone\Get-RSTopicPack -Path $Pack.Path).State | Should -Be 'InSetup'
        }
        finally { script:Use-GitHome $script:User }
    }

    It 'creates nothing under -WhatIf' {
        $Folder = Join-Path $TestDrive 'whatif'
        New-TopicPack -Path $Folder -Name 'x' -WhatIf
        Test-Path $Folder | Should -BeFalse
    }

    It 'refuses a folder inside OneDrive and leaves nothing behind, by each of its variables (t/3467)' {
        $Synced = Join-Path $TestDrive 'OneDrive'
        $null = New-Item -ItemType Directory -Path $Synced
        foreach ($Variable in 'OneDrive', 'OneDriveConsumer', 'OneDriveCommercial') {
            $Old = [Environment]::GetEnvironmentVariable($Variable)
            [Environment]::SetEnvironmentVariable($Variable, $Synced)
            try {
                $Folder = Join-Path $Synced 'Documents' 'Energy policy'
                { New-TopicPack -Path $Folder -Name 'Energy policy' } | Should -Throw "*is in OneDrive*AI Triad topics*"
                { New-TopicPack -Path $Synced -Name 'x' } | Should -Throw '*is in OneDrive*'
                @(Get-ChildItem -LiteralPath $Synced -Force) | Should -BeNullOrEmpty
            }
            finally { [Environment]::SetEnvironmentVariable($Variable, $Old) }
        }
    }

    It 'still creates a topic beside OneDrive, in a folder with spaces in its name (t/3467)' {
        $Old = $env:OneDrive
        $env:OneDrive = Join-Path $TestDrive 'OneDrive'
        try {
            $Folder = Join-Path $TestDrive 'OneDriveOther' 'Energy policy'
            (New-TopicPack -Path $Folder -Name 'Energy policy' 6>$null).Name | Should -Be 'Energy policy'
            Test-Path -LiteralPath (Join-Path $Folder 'setup' 'flow.json') | Should -BeTrue
        }
        finally { $env:OneDrive = $Old }
    }
}

Describe 'Use-TopicPack' {
    It 'points the data root, the sources root and the data folders at the pack, and writes nothing' {
        $Pack = script:New-Pack 'use-a'
        $Before = @(Get-ChildItem $Pack.Path -Recurse -File -Force | ForEach-Object { "$($_.FullName)|$((Get-FileHash $_.FullName).Hash)" })
        $Opened = Use-TopicPack $Pack.Path 6>$null
        $Opened.State | Should -Be 'InSetup'
        InModuleScope AITriad -Parameters @{ Root = $Pack.Path } {
            Get-DataRoot | Should -Be (Resolve-Path $Root).Path
            Get-SourcesDir | Should -Be ([System.IO.Path]::GetFullPath((Join-Path $Root 'sources')))
            Get-TaxonomyDir | Should -Be (Join-Path (Get-DataRoot) 'taxonomy')
            Get-ConflictsDir | Should -Be (Join-Path (Get-DataRoot) 'conflicts')
        }
        @(Get-ChildItem $Pack.Path -Recurse -File -Force | ForEach-Object { "$($_.FullName)|$((Get-FileHash $_.FullName).Hash)" }) | Should -Be $Before
    }

    It 'refuses a folder that is not a pack, and leaves the open topic as it was' {
        $Folder = Join-Path $TestDrive 'not-a-pack'
        $null = New-Item -ItemType Directory $Folder
        $Open = $env:AI_TRIAD_DATA_ROOT
        { Use-TopicPack $Folder } | Should -Throw '*neither topic.json nor setup/flow.json*'
        $env:AI_TRIAD_DATA_ROOT | Should -Be $Open
    }
}

Describe 'Save-TopicDraft and the flow writer' {
    It 'saves a draft, raises the revision and marks the stage in progress' {
        $Pack = script:New-Pack 'draft-a'
        $Saved = Save-TopicDraft -Path $Pack.Path -Stage 2 -Draft @{ schemaVersion = 1; note = 'first' } 6>$null
        $Saved.Revision | Should -Be 1
        $Flow = Get-RSTopicFlow -Path $Pack.Path
        $Flow['stages']['2']['state'] | Should -Be 'in_progress'
        $Flow['stages']['2']['draft']['note'] | Should -Be 'first'
        $Again = Save-TopicDraft -Path $Pack.Path -Stage 2 -Draft @{ schemaVersion = 1; note = 'second' } -DraftUpdatedAt $Saved.DraftUpdatedAt 6>$null
        $Again.Revision | Should -Be 2
    }

    It 'refuses a second writer that started from an older draft (Changed)' {
        $Pack = script:New-Pack 'draft-b'
        $First = Save-TopicDraft -Path $Pack.Path -Stage 1 -Draft @{ schemaVersion = 1; note = 'app' } 6>$null
        $Caught = { Save-TopicDraft -Path $Pack.Path -Stage 1 -Draft @{ schemaVersion = 1; note = 'terminal' } 6>$null } | Should -Throw -PassThru
        $Caught.Exception.Data['TopicCode'] | Should -Be 'Changed'
        (Get-RSTopicFlow -Path $Pack.Path)['stages']['1']['draft']['note'] | Should -Be 'app'
    }

    It 'refuses an edit while the stage runs (Busy), and a second run of it' {
        $Pack = script:New-Pack 'busy'
        Lock-RSTopicStage -Path $Pack.Path -Stage 4
        try {
            $Caught = { Save-TopicDraft -Path $Pack.Path -Stage 4 -Draft @{ schemaVersion = 1 } 6>$null } | Should -Throw -PassThru
            $Caught.Exception.Data['TopicCode'] | Should -Be 'Busy'
            { Lock-RSTopicStage -Path $Pack.Path -Stage 4 } | Should -Throw '*already running*'
            { Save-TopicDraft -Path $Pack.Path -Stage 3 -Draft @{ schemaVersion = 1 } 6>$null } | Should -Not -Throw
        }
        finally { Unlock-RSTopicStage -Path $Pack.Path -Stage 4 }
        { Save-TopicDraft -Path $Pack.Path -Stage 4 -Draft @{ schemaVersion = 1 } 6>$null } | Should -Not -Throw
    }

    It 'takes over a lock left by a process that is gone' {
        $Pack = script:New-Pack 'stale'
        $Gone = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList '-NoProfile', '-Command', 'exit' -PassThru -RedirectStandardOutput (Join-Path $TestDrive 'gone.out')
        $Gone.WaitForExit()
        foreach ($Lock in 'flow.lock', 'stage-1.lock') { [System.IO.File]::WriteAllText((Join-Path $Pack.Path 'setup' $Lock), "$($Gone.Id) 1") }
        $Saved = Save-TopicDraft -Path $Pack.Path -Stage 1 -Draft @{ schemaVersion = 1 } 3>$null 6>$null
        $Saved.Revision | Should -Be 1
        { Lock-RSTopicStage -Path $Pack.Path -Stage 1 3>$null } | Should -Not -Throw
        Unlock-RSTopicStage -Path $Pack.Path -Stage 1
    }

    It 'cleans and shortens a provider error, and the topic still opens' {
        $Pack = script:New-Pack 'long-error'
        $Message = "<html>`r`n<b>500</b>`n" + ('x' * 1000)
        & (Get-Module RosettaStone) {
            param($Root, $Message)
            $null = Update-RSSetupFlow -Path $Root -Change {
                param($Flow)
                $Entry = Get-RSSetupStage -Flow $Flow -Stage 1
                $Entry['lastRun'] = [ordered]@{ outcome = 'failed'; message = $Message; at = '2026-12-24T15:00:00Z' }
                $Entry['state'] = 'approved'
                $Entry['approved'] = [ordered]@{ by = 'Sam <sam@example.invalid>'; at = '2026-12-24T15:00:00Z' }
            }
        } $Pack.Path $Message
        $Stage = (Get-RSTopicFlow -Path $Pack.Path)['stages']['1']
        $Stage['lastRun']['message'].Length | Should -BeLessOrEqual 300
        $Stage['lastRun']['message'] | Should -Not -Match '[<>\r\n]'
        $Stage['approved']['by'] | Should -Not -Match '[@<>]'
        (RosettaStone\Get-RSTopicPack -Path $Pack.Path).State | Should -Be 'InSetup'
    }

    It 'keeps the old file when a change would break the schema (Internal)' {
        $Pack = script:New-Pack 'bad-change'
        $File = Join-Path $Pack.Path 'setup' 'flow.json'
        $Before = Get-Content -Raw $File
        $Caught = { Add-RSTopicStageCost -Path $Pack.Path -Stage 1 -CostUsd 0.1 -Calls 1; & (Get-Module RosettaStone) { param($P) Update-RSSetupFlow -Path $P -Change { param($f) $f['budgetUsd'] = -1 } } $Pack.Path } | Should -Throw -PassThru
        $Caught.Exception.Data['TopicCode'] | Should -Be 'Internal'
        (Get-RSTopicFlow -Path $Pack.Path)['stages']['1']['costUsd'] | Should -Be 0.1
        Get-Content -Raw $File | Should -Not -Match 'budgetUsd'
        Test-Path (Join-Path $Pack.Path 'setup' 'flow.lock') | Should -BeFalse
    }
}

Describe 'the folder state' {
    It 'reads an invalid flow with no topic.json as broken' {
        $Pack = script:New-Pack 'broken'
        Set-Content (Join-Path $Pack.Path 'setup' 'flow.json') '{ "schemaVersion": 1 }'
        (RosettaStone\Get-RSTopicPack -Path $Pack.Path).State | Should -Be 'Broken'
        { Use-TopicPack $Pack.Path } | Should -Throw
    }

    It 'reads the two-pack fixture as ready' {
        $State = RosettaStone\Get-RSTopicPack -Path (Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a')
        $State.State | Should -Be 'Ready'
        $State.TopicId | Should -Be 'tidal-power'
        $State.TaxonomyDir | Should -Be 'taxonomy/data'
    }
}

Describe 'the run helpers' {
    It 'turns a refusal into the contract''s error object, and hides an unexpected exception''s text' {
        $Pack = script:New-Pack 'errors'
        $Record = try { RosettaStone\New-RSTopicPack -Path $Pack.Path -Name 'x' } catch { $_ }
        (RosettaStone\New-RSTopicError -ErrorRecord $Record).code | Should -Be 'InvalidInput'
        $Raw = try { throw 'sk-secret-text' } catch { $_ }
        $Object = RosettaStone\New-RSTopicError -ErrorRecord $Raw
        $Object.code | Should -Be 'Internal'
        ($Object | ConvertTo-Json) | Should -Not -Match 'sk-secret'
    }

    It 'sends nextSteps as a list with one step and with none' {
        $One = try { RosettaStone\New-RSTopicPack -Path (script:New-Pack 'steps').Path -Name 'x' } catch { $_ }
        $One.TargetObject['NextSteps'] = @('Only step')
        (RosettaStone\New-RSTopicError -ErrorRecord $One | ConvertTo-Json -Compress) | Should -Match '"nextSteps":\["Only step"\]'
        $Raw = try { throw 'x' } catch { $_ }
        (RosettaStone\New-RSTopicError -ErrorRecord $Raw | ConvertTo-Json -Compress) | Should -Match '"nextSteps":\[\]'
    }

    It 'sees the cancel file' {
        $File = Join-Path $TestDrive 'cancel'
        RosettaStone\Test-RSTopicCancel -CancelFile $File | Should -BeFalse
        Set-Content $File ''
        RosettaStone\Test-RSTopicCancel -CancelFile $File | Should -BeTrue
        RosettaStone\Test-RSTopicCancel | Should -BeFalse
    }
}

Describe 'a topic still in setup is never written as the AI topic' {
    It 'gives an invalid context, which writing commands refuse' {
        $Pack = script:New-Pack 'in-setup'
        $null = Use-TopicPack $Pack.Path 6>$null
        InModuleScope AITriad {
            $Context = Get-AITriadTopicContext 3>$null
            $Context.IsValid | Should -BeFalse
            $Context.ValidityProblem | Should -Match 'still being set up'
        }
    }
}

Describe 'the two repositories of a pack (t/3174)' {
    BeforeAll {
        # core.fsmonitor names a program git runs on status; it writes a mark if it ever runs.
        function script:Add-Planted([string]$Repository, [string]$Mark) {
            $Program = "$Repository/.git/planted.sh"
            [System.IO.File]::WriteAllText($Program, "#!/bin/sh`necho ran > '$($Mark.Replace('\', '/'))'`n")
            if (-not $IsWindows) { & chmod +x $Program }
            Add-Content -LiteralPath (Join-Path $Repository '.git' 'config') -Value "[core]`n`tfsmonitor = $($Program.Replace('\', '/'))"
        }
    }

    It 'keeps documents out of the pack''s history and in the sources repository' {
        $Pack = script:New-Pack 'two-repos'
        $Pack.SourcesCommit | Should -Match '^[0-9a-f]{40}$'
        $Sources = Join-Path $Pack.Path 'sources'
        Set-Content (Join-Path $Sources 'doc.md') 'someone else''s words'
        $null = Invoke-RSTopicGit -Path $Pack.Path -Arguments @('add', '-A')
        (Invoke-RSTopicGit -Path $Pack.Path -Arguments @('ls-files', 'sources')).Output.Trim() | Should -BeNullOrEmpty
        $null = Invoke-RSTopicGit -Path $Sources -Arguments @('add', '--', 'doc.md')
        (Invoke-RSTopicGit -Path $Sources -Arguments @('commit', '--no-verify', '-m', 'doc', '--', 'doc.md')).ExitCode | Should -Be 0
    }

    It 'never runs the program <Where> names in core.fsmonitor, on open or on a write' -ForEach @(@{ Where = 'the pack'; Sub = '' }, @{ Where = 'sources/'; Sub = 'sources' }) {
        $Pack = script:New-Pack "planted-$($Sub.Length)"
        $Repository = if ($Sub) { Join-Path $Pack.Path $Sub } else { $Pack.Path }
        $Mark = Join-Path $TestDrive "ran-$($Sub.Length)"
        script:Add-Planted $Repository $Mark
        Set-Content (Join-Path $Repository 'README.md') 'changed'
        # The control: plain git does run it, so the absent mark below means something.
        $null = & git -C $Repository status 2>$null
        $Mark | Should -Exist
        Remove-Item $Mark
        $null = Use-TopicPack $Pack.Path 6>$null
        InModuleScope AITriad -Parameters @{ File = (Join-Path $Repository 'README.md') } {
            param($File)
            Assert-CleanDataTree -Path $File -Force -WarningAction SilentlyContinue
        }
        $Mark | Should -Not -Exist
    }

    It 'does not open a pack when <Where> has a refused setting, and names the folder' -ForEach @(@{ Where = 'the pack'; Sub = '' }, @{ Where = 'sources/'; Sub = 'sources' }) {
        $Pack = script:New-Pack "refused-$($Sub.Length)"
        $Repository = if ($Sub) { Join-Path $Pack.Path $Sub } else { $Pack.Path }
        Add-Content -LiteralPath (Join-Path $Repository '.git' 'config') -Value "[alias]`n`tup = status"
        $Before = $env:AI_TRIAD_DATA_ROOT
        $Message = try { Use-TopicPack $Pack.Path 6>$null; '' } catch { $_.Exception.Message }
        $Message | Should -Match 'alias\.up'
        $Message.Replace('\', '/') | Should -Match ([regex]::Escape($Repository.Replace('\', '/')))
        $env:AI_TRIAD_DATA_ROOT | Should -Be $Before
    }

    It 'opens a pack with no sources repository, with a warning' {
        $Pack = script:New-Pack 'no-sources'
        Remove-Item -Recurse -Force (Join-Path $Pack.Path 'sources')
        $null = Use-TopicPack $Pack.Path -WarningVariable Warned -WarningAction SilentlyContinue 6>$null
        "$Warned" | Should -Match 'not a git repository'
    }

    It 'refuses a linked sources folder and writes nothing at its target' {
        $Pack = script:New-Pack 'linked'
        $Sources = Join-Path $Pack.Path 'sources'
        $Target = Join-Path $TestDrive 'elsewhere'
        $null = New-Item -ItemType Directory $Target
        $null = Use-TopicPack $Pack.Path 6>$null
        Remove-Item -Recurse -Force $Sources
        $null = New-Item -ItemType $(if ($IsWindows) { 'Junction' } else { 'SymbolicLink' }) -Path $Sources -Target $Target
        (RosettaStone\Get-RSTopicPack -Path $Pack.Path).State | Should -Be 'Broken'
        { Use-TopicPack $Pack.Path 6>$null } | Should -Throw -ExpectedMessage '*link*'
        { InModuleScope AITriad { Get-SourcesDir } } | Should -Throw -ExpectedMessage '*link*'
        { Invoke-RSTopicGit -Path $Sources -Arguments @('status') } | Should -Throw
        @(Get-ChildItem $Target) | Should -HaveCount 0
    }

    It 'prints no command and no control characters for a key that holds shell syntax' {
        $Pack = script:New-Pack 'odd-key'
        Add-Content (Join-Path $Pack.Path '.git' 'config') "[alias `"x;calc$([char]27)[2J`"]`n`tup = status"
        $Message = try { Invoke-RSTopicGit -Path $Pack.Path -Arguments @('status') } catch { $_.Exception.Message }
        $Message | Should -Match 'x;calc'
        $Message | Should -Not -Match '--unset'
        $Message | Should -Not -Match ([char]27)
    }
}

Describe 'what counts as a topic pack (t/3174)' {
    It 'is checked without setup/flow.json, in a child process and in the Python guard' {
        $Pack = script:New-Pack 'no-flow'
        Copy-Item (Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a' 'topic.json') $Pack.Path
        Remove-Item (Join-Path $Pack.Path 'setup' 'flow.json')
        $Program = "$($Pack.Path)/.git/planted.sh".Replace('\', '/')
        $Mark = (Join-Path $TestDrive 'ran-no-flow').Replace('\', '/')
        [System.IO.File]::WriteAllText($Program, "#!/bin/sh`necho ran > '$Mark'`n")
        if (-not $IsWindows) { & chmod +x $Program }
        Add-Content -LiteralPath (Join-Path $Pack.Path '.git' 'config') -Value "[core]`n`tfsmonitor = $Program"
        $File = Join-Path $Pack.Path 'README.md'
        Set-Content $File 'changed'
        $null = & git -C $Pack.Path status 2>$null
        $Mark | Should -Exist
        Remove-Item $Mark

        $Module = Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psm1'
        $env:AI_TRIAD_DATA_ROOT = $Pack.Path
        & (Get-Process -Id $PID).Path -NoProfile -Command "Import-Module '$Module' -WarningAction SilentlyContinue; & (Get-Module AITriad) { Assert-CleanDataTree -Path '$File' -Force -WarningAction SilentlyContinue }" *> $null
        $Mark | Should -Not -Exist
        $Python = Get-Command python, python3 -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($Python) {
            & $Python.Source -c "import sys; sys.path.insert(0, sys.argv[1]); import data_tree_guard as g; g.is_data_tree_clean(sys.argv[2]) or sys.exit(7)" (Join-Path $script:Repo 'scripts') $File *> $null
            # A changed file in a topic pack counts as dirty (t/3279). 7 is that answer; any other failure has another code.
            $LASTEXITCODE | Should -Be 7
            $Mark | Should -Not -Exist
        }
    }

    It 'excepts the configured data root and a worktree it lists, not a folder that only claims to be one' {
        $Root = Join-Path $TestDrive 'data-root'
        $null = New-Item -ItemType Directory $Root
        Set-Content (Join-Path $Root 'topic.json') '{}'
        $null = & git -C $Root init -q
        $null = & git -C $Root add -A
        $null = & git -C $Root commit -qm data
        $Tree = Join-Path $TestDrive 'data-tree'
        $null = & git -C $Root worktree add -q $Tree 2>&1
        $Claim = Join-Path $TestDrive 'claim'
        $null = New-Item -ItemType Directory $Claim
        Set-Content (Join-Path $Claim 'topic.json') '{}'
        Copy-Item (Join-Path $Tree '.git') (Join-Path $Claim '.git')
        RosettaStone\Get-RSTopicFolder -Path $Root -PlainGitRoot $Root | Should -Be ''
        RosettaStone\Get-RSTopicFolder -Path $Tree -PlainGitRoot $Root | Should -Be ''
        RosettaStone\Get-RSTopicFolder -Path $Claim -PlainGitRoot $Root | Should -Be $Claim
        RosettaStone\Get-RSTopicFolder -Path $Root | Should -Be $Root
    }
}
