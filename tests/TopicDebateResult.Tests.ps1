#Requires -Version 7.0
# Tag: unit (t/3392): the test debate's result and usage are read from real program output, which carries progress lines.
# Invoke-TopicDebateCli is not mocked: a stand-in 'npx' on PATH prints what cli.ts prints.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot

    $script:Bin = Join-Path $TestDrive 'bin'
    $null = New-Item -ItemType Directory -Path $script:Bin -Force
    if ($IsWindows) { [System.IO.File]::WriteAllText((Join-Path $script:Bin 'npx.cmd'), "@echo off`r`ntype `"%~dp0out.txt`"`r`n") }
    else {
        [System.IO.File]::WriteAllText((Join-Path $script:Bin 'npx'), "#!/bin/sh`ncat `"`$(dirname `"`$0`")/out.txt`"`n")
        & chmod +x (Join-Path $script:Bin 'npx')
    }
    $script:Path = $env:PATH
    $env:PATH = $script:Bin + [System.IO.Path]::PathSeparator + $env:PATH

    function script:Invoke-WithOutput([string[]]$Lines) {
        [System.IO.File]::WriteAllText((Join-Path $script:Bin 'out.txt'), ($Lines -join "`n") + "`n")
        $Out = Join-Path $TestDrive 'debates'
        $null = New-Item -ItemType Directory -Path $Out -Force
        Set-Content -LiteralPath (Join-Path $Out 'voices-debate.json') -Value '{}'
        InModuleScope AITriad -Parameters @{ O = $Out; R = $TestDrive } {
            Invoke-TopicDebateCli -Config @{ outputDir = $O; slug = 'voices' } -DataRoot $R
        }
    }
}

AfterAll {
    $env:PATH = $script:Path
    Exit-IsolatedDataRoot
}

Describe 'the test debate result is read from the program output (t/3392)' {
    It 'reads usage from a pretty-printed result between progress lines' {
        $Result = @{ success = $true; stats = @{ usage = @(@{ model = 'm'; calls = 3; inputTokens = 10; outputTokens = 5 }) } } | ConvertTo-Json -Depth 6
        $Reply = script:Invoke-WithOutput -Lines (@('[AN] Taxonomy ref ID removed (unknown): x', 'normalising { not json', '{ also not json') + @($Result -split "`r?`n") + @('done', ''))
        $Reply.stats.usage[0].calls | Should -Be 3
    }

    It 'reads the usage from a capture of the real command-line output' {
        # Captured from lib/debate/cli.ts in a rehearsal run (model replies recorded); local paths replaced.
        $Real = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'fixtures' 'topic-debate' 'cli-stdout.txt')
        $Real[0] | Should -Match '^\[onnxEmbedding\]'   # the line that broke the old whole-output parse
        $Reply = script:Invoke-WithOutput -Lines $Real
        $Reply.stats.usage[0].calls | Should -Be 42
        $Reply.stats.usage[0].inputTokens | Should -Be 42000
    }

    It 'reads a one-line result' {
        $Reply = script:Invoke-WithOutput -Lines @('progress', '{"success":true,"stats":{"usage":[{"calls":2}]}}')
        $Reply.stats.usage[0].calls | Should -Be 2
    }

    It 'still returns the debate, with no usage and a warning, when nothing readable is printed' {
        $Reply = script:Invoke-WithOutput -Lines @('only progress') 3>&1
        @($Reply | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count | Should -Be 1
        @($Reply | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[0].stats | Should -BeNullOrEmpty
    }
}
