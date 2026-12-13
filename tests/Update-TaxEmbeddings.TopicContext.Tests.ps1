# Tag: unit (t/2075 step 3, Update-TaxEmbeddings moves to RosettaStone)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Update-RSTaxEmbeddings works on a topic context (PA t/2075#7, TL t/2130#6 condition c): the taxonomy directory and data root are context
    facts, an INVALID topic.json stops the command before ANY write, and the AITriad wrapper keeps its own warning text.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "ute-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Get-Py { if (Get-Command python -ErrorAction SilentlyContinue) { 'python' } elseif (Get-Command python3 -ErrorAction SilentlyContinue) { 'python3' } else { $null } }
    # A snapshot of everything under a directory: relative names and content hashes.
    function script:Get-Snapshot([string]$Dir) { @(Get-ChildItem -LiteralPath $Dir -Recurse -File | Sort-Object FullName | ForEach-Object { "$($_.FullName.Substring($Dir.Length))|$((Get-FileHash -LiteralPath $_.FullName).Hash)" }) }
    # A fake loader that WRITES into the taxonomy directory if it ever runs, so "did not write" is observable.
    function script:New-Setup([string]$TaxRel) {
        $root = script:New-Dir
        $scripts = Join-Path $root 'scripts'; $data = Join-Path $root 'data'; $tax = Join-Path $data $TaxRel
        New-Item -ItemType Directory -Path $scripts, $tax -Force | Out-Null
        $marker = ($tax -replace '\\', '/') + '/RAN.txt'
        Set-Content -Path (Join-Path $scripts 'embed_taxonomy.py') -Value "open(r'$marker', 'w').write('ran')" -Encoding utf8
        Set-Content -Path (Join-Path $tax 'embeddings.json') -Value '{"nodes":{}}' -Encoding utf8
        @{ Root = $root; Scripts = $scripts; Data = $data; Tax = $tax }
    }
}

Describe 'Update-TaxEmbeddings on a topic context (t/2075 step 3)' -Tag 'unit' {
    It 'an INVALID topic.json stops it before any write: it throws, the loader never runs, and nothing in the taxonomy directory changed' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $s = script:New-Setup 'taxonomy/Origin'
        [System.IO.File]::WriteAllText((Join-Path $s.Data 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
        $before = script:Get-Snapshot $s.Data
        $r = InModuleScope AITriad -Parameters @{ S = $s; RS = (Get-Module RosettaStone) } {
            param($S, $RS)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $orig = & $RS { $script:ModuleParent }; & $RS { param($v) $script:ModuleParent = $v } $S.Scripts
            Mock Get-DataRoot { $S.Data }
            Mock git -ModuleName RosettaStone -MockWith { $global:LASTEXITCODE = 0; 'true' }
            try {
                $err = try { Update-TaxEmbeddings 2>$null 3>$null 6>$null; $null } catch { $_.Exception.Message }
                @{ Err = $err }
            } finally { & $RS { param($v) $script:ModuleParent = $v } $orig }
        } 2>$null
        $r.Err | Should -BeLike '*invalid manifest*write is refused*'
        Test-Path (Join-Path $s.Tax 'RAN.txt') | Should -BeFalse -Because 'the loader must not run'
        script:Get-Snapshot $s.Data | Should -Be $before -Because 'nothing in the data directory changed'
    }

    It 'CONTEXT SWAP: the taxonomy directory and data root come from the manifest and the context (a renamed taxonomyDir is where embeddings.json is committed from)' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $s = script:New-Setup 'my/tax'
        $m = script:Get-Pack; $m['topic']['taxonomyDir'] = 'my/tax'
        [System.IO.File]::WriteAllText((Join-Path $s.Data 'topic.json'), ($m | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
        $r = InModuleScope AITriad -Parameters @{ S = $s; RS = (Get-Module RosettaStone) } {
            param($S, $RS)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $orig = & $RS { $script:ModuleParent }; & $RS { param($v) $script:ModuleParent = $v } $S.Scripts
            Mock Get-DataRoot { $S.Data }
            $script:GitArgs = [System.Collections.Generic.List[string]]::new()
            Mock git -ModuleName RosettaStone -MockWith {
                $global:LASTEXITCODE = 0
                $global:UteGit.Add(($args -join ' '))
                if ($args -contains 'rev-parse') { return 'true' }
                if ($args -contains 'status') { return ' M x' }
                return $null
            }
            $global:UteGit = $script:GitArgs
            try { Update-TaxEmbeddings 6>$null 3>$null; @($script:GitArgs) } finally { & $RS { param($v) $script:ModuleParent = $v } $orig; Remove-Variable UteGit -Scope Global -ErrorAction SilentlyContinue }
        }
        Test-Path (Join-Path $s.Tax 'RAN.txt') | Should -BeTrue -Because 'the loader ran for the valid manifest'
        $joined = $r -join "`n"
        $joined | Should -BeLike '*my?tax?embeddings.json*' -Because 'the commit reads the manifest-named taxonomy directory'
        $joined | Should -BeLike "*-C $($s.Data)*"
    }

    It 'a platform warning keeps the AITriad command name (and the platform command warns under its own)' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $s = script:New-Setup 'taxonomy/Origin'
        $w = InModuleScope AITriad -Parameters @{ S = $s; RS = (Get-Module RosettaStone) } {
            param($S, $RS)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $orig = & $RS { $script:ModuleParent }; & $RS { param($v) $script:ModuleParent = $v } $S.Scripts
            Mock Get-DataRoot { $S.Data }
            Mock git -ModuleName RosettaStone -MockWith { $global:LASTEXITCODE = 128; $null }
            try {
                $wrapper = @(Update-TaxEmbeddings 6>$null 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
                $platform = @(RosettaStone\Update-RSTaxEmbeddings -TopicContext (Get-AITriadTopicContext) 6>$null 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
                @{ Wrapper = $wrapper; Platform = $platform }
            } finally { & $RS { param($v) $script:ModuleParent = $v } $orig }
        }
        @($w.Wrapper | Where-Object { $_ -like 'Update-TaxEmbeddings: -AutoCommit skipped*not a git work tree*' }).Count | Should -Be 1
        @($w.Platform | Where-Object { $_ -like 'Update-RSTaxEmbeddings: -AutoCommit skipped*not a git work tree*' }).Count | Should -Be 1
    }

    It 'a missing loader script is refused with the old text, and nothing runs' {
        $s = script:New-Setup 'taxonomy/Origin'
        Remove-Item (Join-Path $s.Scripts 'embed_taxonomy.py')
        $msg = InModuleScope AITriad -Parameters @{ S = $s; RS = (Get-Module RosettaStone) } {
            param($S, $RS)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $orig = & $RS { $script:ModuleParent }; & $RS { param($v) $script:ModuleParent = $v } $S.Scripts
            Mock Get-DataRoot { $S.Data }
            try { try { Update-TaxEmbeddings 6>$null 3>$null; '' } catch { $_.Exception.Message } } finally { & $RS { param($v) $script:ModuleParent = $v } $orig }
        }
        $msg | Should -BeLike "embed_taxonomy.py not found at $($s.Scripts)*"
    }
}
