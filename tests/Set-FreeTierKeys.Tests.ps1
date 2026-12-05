# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.
#
# t/949: Set-FreeTierKeys.ps1 is a GUI and must never dispatch the production deploy workflow itself
# (deploy-azure.yml needs a recorded go_ref the tool does not hold). Static (AST) checks; the form is not shown.

BeforeAll {
    $script:Path = Join-Path $PSScriptRoot '..\scripts\Set-FreeTierKeys.ps1'
    $tokens = $null; $errs = $null
    $script:Ast = [System.Management.Automation.Language.Parser]::ParseFile($script:Path, [ref]$tokens, [ref]$errs)
    $script:ParseErrors = @($errs)
    $script:Text = Get-Content -LiteralPath $script:Path -Raw
}

Describe 'Set-FreeTierKeys.ps1 (t/949)' {
    It 'parses' {
        $script:ParseErrors.Count | Should -Be 0
    }

    It 'never runs gh workflow run (no dispatch of deploy-azure.yml)' {
        $calls = $script:Ast.FindAll({
            param($n)
            $n -is [System.Management.Automation.Language.CommandAst] -and
            $n.GetCommandName() -eq 'gh' -and
            @($n.CommandElements | ForEach-Object { $_.Extent.Text }) -contains 'workflow'
        }, $true)
        @($calls).Count | Should -Be 0
    }

    It 'prints a command that carries both sha and go_ref, and does not claim a deploy was triggered' {
        $script:Text | Should -Match '-f go_ref='
        $script:Text | Should -Match 'NOT deployed'
        $script:Text | Should -Not -Match 'deploy triggered'
    }
}
