# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/463 (SO p/106#38, TL p/104#163): the staging-data-account preflight in deploy-azure.yml must
# BLOCK only while main.bicep's stagingStateOnSeparateAccount default is true. While it is false,
# a problem is a warning and never stops a prod deploy. An unreadable gate fails closed.
# The step's real script is extracted from the workflow and run under bash with a stub `az`.

$script:HaveBash = [bool](Get-Command bash -ErrorAction SilentlyContinue)

Describe 'deploy-azure.yml t/463 staging data account preflight' {
    BeforeAll {
        $script:Bash = (Get-Command bash -ErrorAction SilentlyContinue)
        $wf = Get-Content (Join-Path $PSScriptRoot '..' '.github' 'workflows' 'deploy-azure.yml') -Raw
        $m = [regex]::Match($wf, '(?s)- name: Preflight staging data account \(t/463\).*?run: \|\r?\n(.*?)\r?\n\s+- name: ')
        $script:Step = $m.Groups[1].Value
        $script:Script = ($script:Step -split "\r?\n" | ForEach-Object { if ($_.Length -ge 10) { $_.Substring(10) } else { $_ } }) -join "`n"

        $script:Root = Join-Path ([IO.Path]::GetTempPath()) ("t463pf-" + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $script:Root 'bin'), (Join-Path $script:Root 'deploy' 'azure') -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $script:Root 'step.sh'), $script:Script.Replace("`r", ''))
        $az = "#!/bin/sh`ncase `"`$*`" in`n *'storage account show'*) echo `"`$FAKE_DSO`";;`n *'share-rm show'*) echo `"`$FAKE_SHARE`";;`nesac`n"
        [IO.File]::WriteAllText((Join-Path $script:Root 'bin' 'az'), $az)
        # WriteAllText leaves the file non-executable; on Linux bash would skip it and find the runner's real az.
        if (-not $IsWindows) { & chmod +x (Join-Path $script:Root 'bin' 'az') }

        function script:Invoke-Preflight([string]$BicepLine, [string]$Dso, [string]$Share) {
            [IO.File]::WriteAllText((Join-Path $script:Root 'deploy' 'azure' 'main.bicep'), "$BicepLine`n")
            $env:FAKE_DSO = $Dso; $env:FAKE_SHARE = $Share
            $env:AZ_RG = 'ai-triad'; $env:STAGING_DATA_ACCOUNT = 'staitriadstg19'
            $bash = $script:Bash.Source
            $rootU = $script:Root.Replace([string][char]92, '/')
            # MSYS bash needs /c/... form: a 'C:/..' entry on PATH splits at the colon and hangs the lookup.
            # Only on Windows (a drive-letter path); on Linux GetTempPath() is already /tmp/ and must stay as is.
            if ($rootU -match '^[A-Za-z]:') { $rootU = '/' + $rootU.Substring(0, 1).ToLower() + $rootU.Substring(2) }
            $out = & $bash -c "cd '$rootU' && PATH='$rootU/bin':`$PATH bash ./step.sh" 2>&1
            [pscustomobject]@{ Exit = $LASTEXITCODE; Out = ($out -join "`n") }
        }
    }
    AfterAll { Remove-Item -Recurse -Force $script:Root -ErrorAction SilentlyContinue }

    It 'extracts the step script' {
        $script:Script | Should -Match 'stagingStateOnSeparateAccount'
    }

    It 'gate false + account broken: warns, exit 0, never blocks' -Skip:(-not $script:HaveBash) {
        $r = Invoke-Preflight 'param stagingStateOnSeparateAccount bool = false' '' ''
        $r.Exit | Should -Be 0
        $r.Out | Should -Match '::warning::WARN t/463 preflight'
        $r.Out | Should -Not -Match '::error::'
    }

    It 'gate false + share missing: warns, exit 0' -Skip:(-not $script:HaveBash) {
        $r = Invoke-Preflight 'param stagingStateOnSeparateAccount bool = false' 'AADKERB' ''
        $r.Exit | Should -Be 0
        $r.Out | Should -Match '::warning::WARN t/463 preflight: share taxonomy-data-staging missing'
    }

    It 'gate true + account broken: error, exit 1' -Skip:(-not $script:HaveBash) {
        $r = Invoke-Preflight 'param stagingStateOnSeparateAccount bool = true' 'None' ''
        $r.Exit | Should -Be 1
        $r.Out | Should -Match '::error::t/463 preflight: staitriadstg19 must exist with AADKERB'
    }

    It 'gate true + share missing: error, exit 1' -Skip:(-not $script:HaveBash) {
        $r = Invoke-Preflight 'param stagingStateOnSeparateAccount bool = true' 'AADKERB' ''
        $r.Exit | Should -Be 1
        $r.Out | Should -Match '::error::t/463 preflight: share taxonomy-data-staging missing'
    }

    It 'healthy account passes with the gate either way' -Skip:(-not $script:HaveBash) {
        foreach ($g in 'true', 'false') {
            $r = Invoke-Preflight "param stagingStateOnSeparateAccount bool = $g" 'AADKERB' 'taxonomy-data-staging'
            $r.Exit | Should -Be 0
            $r.Out | Should -Match "t/463 preflight OK \(gate=$g\)"
        }
    }

    It 'an unreadable gate fails closed, even with a healthy account' -Skip:(-not $script:HaveBash) {
        $r = Invoke-Preflight '// the param was renamed' 'AADKERB' 'taxonomy-data-staging'
        $r.Exit | Should -Be 1
        $r.Out | Should -Match 'could not read the stagingStateOnSeparateAccount default'
    }

    It 'the real main.bicep still carries a parseable gate default of false' {
        $b = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw
        $b | Should -Match '(?m)^param stagingStateOnSeparateAccount bool = false'
    }
}
