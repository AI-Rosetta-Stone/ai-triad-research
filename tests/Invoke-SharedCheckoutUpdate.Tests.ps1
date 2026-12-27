# Tag: unit (t/3045 step 2)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# Real git repositories; the update tool itself (tested by DevOps) and the interactive probe are mocked, so nothing is ever noticed or merged.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'Invoke-SharedCheckoutUpdate' -Tag 'unit' {

    BeforeEach {
        $script:Saved = $env:INTERWEAVE_COLLABORATOR
        $env:INTERWEAVE_COLLABORATOR = $null

        $script:Root = Join-Path $TestDrive "ff-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $bare = Join-Path $script:Root 'origin.git'
        $seed = Join-Path $script:Root 'seed'
        $script:Local = Join-Path $script:Root 'local'
        git init -q --bare --initial-branch=main $bare
        git clone -q $bare $seed 2>$null
        git -C $seed config user.email 't@t.local'; git -C $seed config user.name t
        New-Item -ItemType Directory -Force (Join-Path $seed 'operations/devops') | Out-Null
        Set-Content (Join-Path $seed 'operations/devops/shared-checkout-ff.mjs') '// stub'
        git -C $seed add -A; git -C $seed commit -qm v1; git -C $seed push -q origin HEAD:main 2>$null
        git clone -q $bare $script:Local 2>$null
        Set-Content (Join-Path $seed 'file.txt') 'v2'
        git -C $seed add -A; git -C $seed commit -qm v2; git -C $seed push -q origin HEAD:main 2>$null
        # Guarded: the main checkout with a reference-transaction hook in its hooks folder (it allows everything; only its presence matters here).
        Set-Content (Join-Path $script:Local '.git/hooks/reference-transaction') "#!/bin/sh`nexit 0`n"

        Mock -ModuleName AITriad Test-InteractiveSession { $true }
        Mock -ModuleName AITriad Confirm-SharedCheckoutUpdate { $true }
        Mock -ModuleName AITriad Invoke-SharedCheckoutFfTool { [pscustomobject]@{ ExitCode = 0; Action = 'fast-forwarded'; Reasons = @() } }
    }

    AfterEach { $env:INTERWEAVE_COLLABORATOR = $script:Saved }

    It 'runs the tool as human for a person at a prompt, naming the DevOps Lead' {
        InModuleScope AITriad -Parameters @{ P = $script:Local } { param($P) Invoke-SharedCheckoutUpdate -CodeRoot $P 6>$null }
        Should -Invoke -ModuleName AITriad Invoke-SharedCheckoutFfTool -Times 1 -Exactly -ParameterFilter {
            $Sender -eq 'human' -and $Lead -eq 'cad2074a-520d-414b-a665-d505a9d24de5' -and $CodeRoot -eq $script:Local
        }
    }

    It 'runs the tool as the agent itself in an agent session, never as human' {
        $env:INTERWEAVE_COLLABORATOR = '11111111-2222-3333-4444-555555555555'
        InModuleScope AITriad -Parameters @{ P = $script:Local } { param($P) Invoke-SharedCheckoutUpdate -CodeRoot $P 6>$null }
        Should -Invoke -ModuleName AITriad Invoke-SharedCheckoutFfTool -Times 1 -Exactly -ParameterFilter { $Sender -eq '11111111-2222-3333-4444-555555555555' }
    }

    It 'does not run the tool with nobody at a prompt and no agent id' {
        Mock -ModuleName AITriad Test-InteractiveSession { $false }
        $out = InModuleScope AITriad -Parameters @{ P = $script:Local } { param($P) Invoke-SharedCheckoutUpdate -CodeRoot $P 6>&1 3>&1 }
        Should -Invoke -ModuleName AITriad Invoke-SharedCheckoutFfTool -Times 0 -Exactly
        ($out -join "`n") | Should -Match 'was not updated'
    }

    It 'does not notice anyone when there is nothing to update' {
        git -C $script:Local pull -q 2>$null
        InModuleScope AITriad -Parameters @{ P = $script:Local } { param($P) Invoke-SharedCheckoutUpdate -CodeRoot $P 6>$null }
        Should -Invoke -ModuleName AITriad Invoke-SharedCheckoutFfTool -Times 0 -Exactly
    }

    It 'leaves a checkout without the hook to the normal launch pull' {
        Remove-Item (Join-Path $script:Local '.git/hooks/reference-transaction')
        InModuleScope AITriad -Parameters @{ P = $script:Local } { param($P) Invoke-SharedCheckoutUpdate -CodeRoot $P 6>$null }
        Should -Invoke -ModuleName AITriad Invoke-SharedCheckoutFfTool -Times 0 -Exactly
    }

    It 'reports a held or refused run and does not retry it' {
        Mock -ModuleName AITriad Invoke-SharedCheckoutFfTool { [pscustomobject]@{ ExitCode = 3; Action = 'held'; Reasons = @('p/1#2') } }
        $out = InModuleScope AITriad -Parameters @{ P = $script:Local } { param($P) Invoke-SharedCheckoutUpdate -CodeRoot $P 6>&1 3>&1 }
        Should -Invoke -ModuleName AITriad Invoke-SharedCheckoutFfTool -Times 1 -Exactly
        ($out -join "`n") | Should -Match 'exit 3: held; p/1#2'
        ($out -join "`n") | Should -Match 'may be behind'
    }

    It 'keeps the launch going when native errors are set to stop and a command exits non-zero' {
        git -C $script:Local remote set-url origin (Join-Path $script:Root 'gone.git')
        {
            InModuleScope AITriad -Parameters @{ P = $script:Local } {
                param($P)
                $ErrorActionPreference = 'Stop'
                $PSNativeCommandUseErrorActionPreference = $true
                Invoke-SharedCheckoutUpdate -CodeRoot $P 6>$null 3>$null
            }
        } | Should -Not -Throw
    }

    It 'refuses a collaborator variable that is not an id, even at a prompt' {
        $env:INTERWEAVE_COLLABORATOR = 'human'
        InModuleScope AITriad -Parameters @{ P = $script:Local } { param($P) Invoke-SharedCheckoutUpdate -CodeRoot $P 6>$null 3>$null }
        Should -Invoke -ModuleName AITriad Invoke-SharedCheckoutFfTool -Times 0 -Exactly
    }

    It 'reads <Argument> as non-interactive: <Expected>' -ForEach @(
        @{ Argument = '-NonInteractive'; Expected = $true }
        @{ Argument = '--noninteractive'; Expected = $true }
        @{ Argument = '-noni'; Expected = $true }
        @{ Argument = '/NonInteractive'; Expected = $true }
        @{ Argument = '-NoProfile'; Expected = $false }
    ) {
        InModuleScope AITriad -Parameters @{ A = $Argument } { param($A) Test-NonInteractiveArgument -Argument @('pwsh', $A) } | Should -Be $Expected
    }

    It 'does not run the tool as human when the person does not say yes, and the launch goes on' {
        Mock -ModuleName AITriad Confirm-SharedCheckoutUpdate { $false }
        InModuleScope AITriad -Parameters @{ P = $script:Local } { param($P) Invoke-SharedCheckoutUpdate -CodeRoot $P 6>$null }
        Should -Invoke -ModuleName AITriad Confirm-SharedCheckoutUpdate -Times 1 -Exactly
        Should -Invoke -ModuleName AITriad Invoke-SharedCheckoutFfTool -Times 0 -Exactly
    }

    It 'never asks an agent session' {
        $env:INTERWEAVE_COLLABORATOR = '11111111-2222-3333-4444-555555555555'
        InModuleScope AITriad -Parameters @{ P = $script:Local } { param($P) Invoke-SharedCheckoutUpdate -CodeRoot $P 6>$null }
        Should -Invoke -ModuleName AITriad Confirm-SharedCheckoutUpdate -Times 0 -Exactly
        Should -Invoke -ModuleName AITriad Invoke-SharedCheckoutFfTool -Times 1 -Exactly
    }

    It 'the module never sets the fast-forward token' {
        $hits = Get-ChildItem (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad') -Recurse -Filter *.ps1 |
            Select-String -Pattern 'AITRIAD_SHARED_CHECKOUT_FF'
        @($hits).Count | Should -Be 0
    }
}

Describe 'Confirm-SharedCheckoutUpdate' -Tag 'unit' {

    It 'answers <Expected> for <Case>, asking with No as the default' -ForEach @(
        @{ Case = 'Yes'; Choice = 0; Expected = $true }
        @{ Case = 'No (also what an empty answer gives, being the default)'; Choice = 1; Expected = $false }
        @{ Case = 'a prompt that throws'; Choice = -1; Expected = $false }
    ) {
        InModuleScope AITriad -Parameters @{ Choice = $Choice } {
            param($Choice)
            # A stand-in for $Host whose prompt records the default it was offered.
            $ui = [pscustomobject]@{ Choice = $Choice; Default = $null }
            $ui | Add-Member -MemberType ScriptMethod -Name PromptForChoice -Value {
                param($caption, $message, $choices, $default)
                $this.Default = $default
                if ($this.Choice -lt 0) { throw 'no prompt here' }
                $this.Choice
            }
            $Host = [pscustomobject]@{ UI = $ui }
            $answer = Confirm-SharedCheckoutUpdate 3>$null
            $ui.Default | Should -Be 1
            $answer
        } | Should -Be $Expected
    }
}

Describe 'Show-TaxonomyEditor -UpdateCode' -Tag 'unit' {
    It 'is refused without -Dev' {
        { Show-TaxonomyEditor -UpdateCode } | Should -Throw '*without -Dev*'
    }
}

Describe 'Invoke-SharedCheckoutFfTool result' -Tag 'unit' {
    It 'takes the exit code and the last JSON line of the tool' {
        $tool = Join-Path $TestDrive 'fake-ff.mjs'
        Set-Content $tool 'console.log("working"); console.log(JSON.stringify({ exit: 2, action: "refused", reasons: ["not-on-main"] })); process.exit(2);'
        $r = InModuleScope AITriad -Parameters @{ T = $tool } { param($T) Invoke-SharedCheckoutFfTool -Tool $T -CodeRoot 'x' -Sender 's' -Lead 'l' 6>$null }
        $r.ExitCode | Should -Be 2
        $r.Action | Should -Be 'refused'
        @($r.Reasons) | Should -Be @('not-on-main')
    }
}
