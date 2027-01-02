# Tag: unit (t/2478)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Tests for Update-GitRepository, the launch-path repo sync used by
    Show-TaxonomyEditor (t/2478).
.DESCRIPTION
    Exercises the helper against real temporary git repositories (bare origin +
    clones) rather than mocks, because the contract under test is git's actual
    fast-forward semantics: applies new origin commits, no-ops when current,
    and never throws when the directory is not a repo or history has diverged —
    launch must always proceed.
#>

BeforeAll {
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue -ErrorAction Stop
}

Describe 'Update-GitRepository' -Tag 'unit' {

    BeforeEach {
        $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) "ugr-test-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Path $script:Root -Force | Out-Null

        # Bare origin + a seed clone that pushes the initial commit.
        $script:Bare = Join-Path $script:Root 'origin.git'
        git init --bare --initial-branch=main $script:Bare 2>&1 | Out-Null

        $script:Seed = Join-Path $script:Root 'seed'
        git clone $script:Bare $script:Seed 2>&1 | Out-Null
        Push-Location $script:Seed
        git config user.email 'test@test.local'
        git config user.name 'test'
        Set-Content -Path 'file.txt' -Value 'v1'
        git add file.txt 2>&1 | Out-Null
        git commit -m 'v1' 2>&1 | Out-Null
        git push origin HEAD:main 2>&1 | Out-Null
        Pop-Location

        # The clone under test.
        $script:Local = Join-Path $script:Root 'local'
        git clone $script:Bare $script:Local 2>&1 | Out-Null
        Push-Location $script:Local
        git config user.email 'test@test.local'
        git config user.name 'test'
        Pop-Location
    }

    AfterEach {
        if (Test-Path $script:Root) {
            Remove-Item $script:Root -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    It 'fast-forwards the local clone when origin has new commits' {
        Push-Location $script:Seed
        Set-Content -Path 'file.txt' -Value 'v2'
        git commit -am 'v2' 2>&1 | Out-Null
        git push origin HEAD:main 2>&1 | Out-Null
        Pop-Location

        $Result = InModuleScope AITriad -Parameters @{ P = $script:Local } {
            param($P)
            Update-GitRepository -Path $P -Label 'test repository'
        }

        $Result | Should -BeTrue
        Get-Content (Join-Path $script:Local 'file.txt') | Should -Be 'v2'
    }

    It 'returns $true when already up to date' {
        $Result = InModuleScope AITriad -Parameters @{ P = $script:Local } {
            param($P)
            Update-GitRepository -Path $P -Label 'test repository'
        }
        $Result | Should -BeTrue
    }

    It 'returns $false and does not throw for a directory that is not a git repo' {
        $Plain = Join-Path $script:Root 'plain'
        New-Item -ItemType Directory -Path $Plain -Force | Out-Null

        $Result = InModuleScope AITriad -Parameters @{ P = $Plain } {
            param($P)
            Update-GitRepository -Path $P -Label 'test repository'
        }
        $Result | Should -BeFalse
    }

    It 'returns $false and does not throw when local history has diverged (no fast-forward)' {
        # Local-only commit...
        Push-Location $script:Local
        Set-Content -Path 'file.txt' -Value 'local-change'
        git commit -am 'local divergence' 2>&1 | Out-Null
        Pop-Location
        # ...while origin advances separately.
        Push-Location $script:Seed
        Set-Content -Path 'file.txt' -Value 'remote-change'
        git commit -am 'remote divergence' 2>&1 | Out-Null
        git push origin HEAD:main 2>&1 | Out-Null
        Pop-Location

        $Result = InModuleScope AITriad -Parameters @{ P = $script:Local } {
            param($P)
            Update-GitRepository -Path $P -Label 'test repository'
        }

        $Result | Should -BeFalse
        # Local work is untouched — the helper must never discard changes.
        Get-Content (Join-Path $script:Local 'file.txt') | Should -Be 'local-change'
    }

    It 'says an unpublished edit is safe, the copy is older and whom to ask, and suggests no git command (t/3999)' {
        Push-Location $script:Seed
        Set-Content -Path 'file.txt' -Value 'v2'
        git commit -am 'v2' 2>&1 | Out-Null
        git push origin HEAD:main 2>&1 | Out-Null
        Pop-Location
        # Not committed: an edit the pull would have to overwrite.
        Set-Content -Path (Join-Path $script:Local 'file.txt') -Value 'unpublished edit'

        $out = @(InModuleScope AITriad -Parameters @{ P = $script:Local } { param($P) Update-GitRepository -Path $P -Label 'data repository' } 6>&1 3>&1)
        $out[-1] | Should -BeFalse
        Get-Content (Join-Path $script:Local 'file.txt') | Should -Be 'unpublished edit'
        $text = ($out | Out-String -Width 4096)
        $text | Should -Match 'The data repository could not be updated'
        $text | Should -Match 'local edits are safe: nothing in your files was changed'
        $text | Should -Match 'running on the older copy'
        $text | Should -Match 'Ask DevOps'
        $text | Should -Not -Match '(?i)commit|stash|pull'
    }
}

# t/3045: the main checkout with the repo's real reference-transaction hook is never pulled. The hook refuses a ref move unless the
# fast-forward tool's token is in the environment; a test process started by an agent or CI does not have it.
Describe 'Update-GitRepository in a guarded checkout' -Tag 'unit' {

    BeforeEach {
        $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) "ugr-guard-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Path (Join-Path $script:Root 'hooks') -Force | Out-Null
        Copy-Item (Join-Path $PSScriptRoot '..' '.githooks' 'reference-transaction') (Join-Path $script:Root 'hooks')

        $script:Bare = Join-Path $script:Root 'origin.git'
        git init --bare --initial-branch=main $script:Bare 2>&1 | Out-Null
        $script:Seed = Join-Path $script:Root 'seed'
        git clone $script:Bare $script:Seed 2>&1 | Out-Null
        git -C $script:Seed config user.email 'test@test.local'
        git -C $script:Seed config user.name 'test'
        Set-Content -Path (Join-Path $script:Seed 'file.txt') -Value 'v1'
        git -C $script:Seed add file.txt 2>&1 | Out-Null
        git -C $script:Seed commit -m 'v1' 2>&1 | Out-Null
        git -C $script:Seed push origin HEAD:main 2>&1 | Out-Null
        $script:Local = Join-Path $script:Root 'local'
        git clone $script:Bare $script:Local 2>&1 | Out-Null
        git -C $script:Local config core.hooksPath (Join-Path $script:Root 'hooks')

        $script:Push = {
            param([string]$Text)
            Set-Content -Path (Join-Path $script:Seed 'file.txt') -Value $Text
            git -C $script:Seed commit -am $Text 2>&1 | Out-Null
            git -C $script:Seed push origin HEAD:main 2>&1 | Out-Null
        }
        # HEAD, main, the index and the file: what "unchanged" means.
        $script:State = {
            @(
                git -C $script:Local rev-parse HEAD main
                git -C $script:Local --no-optional-locks ls-files -s
                Get-Content (Join-Path $script:Local 'file.txt')
            ) -join '|'
        }
        # The messages are Write-Host, so stream 6 holds them beside the result.
        $script:Run = {
            param([string]$Path)
            $out = @(InModuleScope AITriad -Parameters @{ P = $Path } { param($P) Update-GitRepository -Path $P -Label 'code repository' } 6>&1)
            $script:Said = @($out | Where-Object { $_ -is [System.Management.Automation.InformationRecord] } | ForEach-Object { [string]$_ })
            $out | Where-Object { $_ -is [bool] }
        }
    }

    AfterEach {
        Remove-Item $script:Root -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'says it is current and returns $true' {
        & $script:Run $script:Local | Should -BeTrue
        $script:Said -join "`n" | Should -Match 'up to date'
    }

    It 'leaves a behind checkout untouched and says how far behind it is' {
        & $script:Push 'v2'
        & $script:Push 'v3'
        $before = & $script:State
        & $script:Run $script:Local | Should -BeFalse
        (& $script:State) | Should -Be $before
        $said = $script:Said -join "`n"
        $said | Should -Match '2 commit\(s\) behind'
        $said | Should -Match '-UpdateCode'
        $said | Should -Match 'shared-checkout-ff\.mjs'
        $said | Should -Not -Match '(?i)\b(commit or|stash|reset|restore)\b'
    }

    It 'names the side branch of a checkout that is ahead, and does not call it up to date (t/3400)' {
        git -C $script:Local -c core.hooksPath=/dev/null switch -q -c data/local-updates 2>&1 | Out-Null
        git -C $script:Local config user.email 'test@test.local'
        git -C $script:Local config user.name 'test'
        Set-Content -Path (Join-Path $script:Local 'file.txt') -Value 'mine'
        git -C $script:Local -c core.hooksPath=/dev/null commit -am 'local' 2>&1 | Out-Null
        $before = & $script:State
        & $script:Run $script:Local | Should -BeFalse
        (& $script:State) | Should -Be $before
        $said = $script:Said -join "`n"
        $said | Should -Match "is on branch 'data/local-updates', not main, and has 1 commit\(s\) that GitHub's main does not have"
        $said | Should -Not -Match 'up to date'
    }

    It 'recognises a half-updated checkout left by a refused pull and leaves it as it is' {
        & $script:Push 'v2'
        git -C $script:Local pull --ff-only 2>&1 | Out-Null
        Get-Content (Join-Path $script:Local 'file.txt') | Should -Be 'v2' -Because 'git rewrites the file before the hook refuses'
        git -C $script:Local rev-parse HEAD | Should -Not -Be (git -C $script:Seed rev-parse HEAD)
        & $script:Push 'v3'
        $before = & $script:State
        & $script:Run $script:Local | Should -BeFalse
        (& $script:State) | Should -Be $before
        $said = $script:Said -join "`n"
        $said | Should -Match 'half-updated'
        $said | Should -Not -Match '(?i)\b(commit or|stash|reset|restore)\b'
    }

    It 'does not call a real local edit half-updated, and keeps it' {
        & $script:Push 'v2'
        Set-Content -Path (Join-Path $script:Local 'file.txt') -Value 'mine'
        $before = & $script:State
        & $script:Run $script:Local | Should -BeFalse
        (& $script:State) | Should -Be $before
        $script:Said -join "`n" | Should -Not -Match 'half-updated'
    }

    It 'says a failed fetch failed, and changes nothing' {
        git -C $script:Local remote set-url origin (Join-Path $script:Root 'missing.git')
        $before = & $script:State
        & $script:Run $script:Local | Should -BeFalse
        (& $script:State) | Should -Be $before
        $script:Said -join "`n" | Should -Match 'Could not fetch'
    }

    It 'still pulls in a linked worktree of the same repository' {
        $tree = Join-Path $script:Root 'linked'
        git -C $script:Local worktree add --track -b side $tree origin/main 2>&1 | Out-Null
        & $script:Push 'v2'
        & $script:Run $tree | Should -BeTrue
        Get-Content (Join-Path $tree 'file.txt') | Should -Be 'v2'
    }
}
