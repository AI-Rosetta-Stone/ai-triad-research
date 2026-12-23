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
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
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
        # The loader writes where ITS ARGUMENT says (--taxonomy-dir), and records every argument it was given.
        $py = "import sys, os`na = sys.argv`nd = a[a.index('--taxonomy-dir') + 1]`nopen(os.path.join(d, 'RAN.txt'), 'w').write('\n'.join(a[1:]))`n"
        Set-Content -Path (Join-Path $scripts 'embed_taxonomy.py') -Value $py -Encoding utf8
        Set-Content -Path (Join-Path $tax 'embeddings.json') -Value '{"nodes":{}}' -Encoding utf8
        @{ Root = $root; Scripts = $scripts; Data = $data; Tax = $tax; TaxRel = $TaxRel }
    }
}

AfterAll {
    Exit-IsolatedDataRoot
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
            Mock Get-ConflictsDir { Join-Path $S.Data 'conflicts' }
            Mock Get-TaxonomyDir { Join-Path $S.Data $S.TaxRel }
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
            Mock Get-ConflictsDir { Join-Path $S.Data 'conflicts' }
            Mock Get-TaxonomyDir { Join-Path $S.Data $S.TaxRel }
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
        $args = @((Get-Content -LiteralPath (Join-Path $s.Tax 'RAN.txt')) | Where-Object { $_ })
        $given = @((Get-Content -LiteralPath (Join-Path $s.Tax 'RAN.txt')) | Where-Object { $_ })
        # t/2223: the manifest's file options (--camp-file key=file, --situations-file, --policy-file / --no-policy) ride beside the two directories; the directories stay each after its option name.
        $fileOpts = @(); $rest = @(); $i = 0
        while ($i -lt $given.Count) {
            if ($given[$i] -in '--camp-file', '--situations-file', '--policy-file') { $fileOpts += $given[$i]; $fileOpts += $given[$i + 1]; $i += 2 }
            elseif ($given[$i] -eq '--no-policy') { $fileOpts += $given[$i]; $i++ }
            else { $rest += $given[$i]; $i++ }
        }
        $fileOpts | Should -Contain '--situations-file'
        @($fileOpts | Where-Object { $_ -eq '--camp-file' }).Count | Should -Be 3
        $given = $rest
        $full = { param($x) if ($x -like '--*' -or $x -eq 'generate') { $x } else { [System.IO.Path]::GetFullPath($x) } }
        @($given | ForEach-Object { & $full $_ }) | Should -Be @('--taxonomy-dir', [System.IO.Path]::GetFullPath($s.Tax), 'generate', '--conflicts-dir', [System.IO.Path]::GetFullPath((Join-Path $s.Data 'conflicts'))) -Because "the loader gets the context's directories, each after its option name, and nothing else"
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
            Mock Get-ConflictsDir { Join-Path $S.Data 'conflicts' }
            Mock Get-TaxonomyDir { Join-Path $S.Data $S.TaxRel }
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

    It 'clears the cache cooldown after the loader runs, so the next command reads the new vectors (t/3006)' {
        $s = script:New-Setup 'taxonomy/Origin'
        $last = InModuleScope AITriad -Parameters @{ S = $s } {
            param($S)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $S.Data }
            Mock Get-TaxonomyDir { Join-Path $S.Data $S.TaxRel }
            Mock Update-RSTaxEmbeddings { }
            $script:TaxonomyCacheLastCheck = [DateTime]::UtcNow
            Update-TaxEmbeddings -AutoCommit:$false 6>$null 3>$null
            @{ Value = $script:TaxonomyCacheLastCheck }
        }
        $last.Value | Should -BeNullOrEmpty
    }

    It 'a missing loader script is refused with the old text, and nothing runs' {
        $s = script:New-Setup 'taxonomy/Origin'
        Remove-Item (Join-Path $s.Scripts 'embed_taxonomy.py')
        $msg = InModuleScope AITriad -Parameters @{ S = $s; RS = (Get-Module RosettaStone) } {
            param($S, $RS)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $orig = & $RS { $script:ModuleParent }; & $RS { param($v) $script:ModuleParent = $v } $S.Scripts
            Mock Get-DataRoot { $S.Data }
            Mock Get-ConflictsDir { Join-Path $S.Data 'conflicts' }
            Mock Get-TaxonomyDir { Join-Path $S.Data $S.TaxRel }
            try { try { Update-TaxEmbeddings 6>$null 3>$null; '' } catch { $_.Exception.Message } } finally { & $RS { param($v) $script:ModuleParent = $v } $orig }
        }
        $msg | Should -BeLike "embed_taxonomy.py not found at $($s.Scripts)*"
    }

    It 'a context with no TaxonomyDir or no ConflictsDir is refused before the loader runs' {
        $scripts = script:New-Dir
        Set-Content -Path (Join-Path $scripts 'embed_taxonomy.py') -Value "open(r'$((Join-Path $scripts 'RAN.txt').Replace([char]92, [char]47))', 'w').write('ran')" -Encoding utf8
        $r = InModuleScope RosettaStone -Parameters @{ Scripts = $scripts; Pack = (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50) } {
            param($Scripts, $Pack)
            $orig = $script:ModuleParent; $script:ModuleParent = $Scripts
            try {
                $noTax = New-RSTopicContext -Manifest $Pack -DataRoot 'd' -ConflictsDir 'c'
                $noConf = New-RSTopicContext -Manifest $Pack -DataRoot 'd' -PackRoot (Join-Path ([System.IO.Path]::GetTempPath()) 'p')
                @{ A = $(try { Update-RSTaxEmbeddings -TopicContext $noTax 6>$null; '' } catch { $_.Exception.Message }); B = $(try { Update-RSTaxEmbeddings -TopicContext $noConf 6>$null; '' } catch { $_.Exception.Message }) }
            } finally { $script:ModuleParent = $orig }
        }
        $r.A | Should -BeLike '*no TaxonomyDir*'
        $r.B | Should -BeLike '*no ConflictsDir*'
        Test-Path (Join-Path $scripts 'RAN.txt') | Should -BeFalse -Because 'the loader must not run on a context that cannot tell it where to work'
    }

    It 'REFUSES a taxonomy-directory mismatch before the loader runs; WITH a topic.json it says align, WITHOUT one it says add a topic.json (each pinned)' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $s = script:New-Setup 'taxonomy/Origin'
        $run = @'
            param($S, $RS)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $orig = & $RS { $script:ModuleParent }; & $RS { param($v) $script:ModuleParent = $v } $S.Scripts
            Mock Get-DataRoot { $S.Data }
            Mock Get-ConflictsDir { Join-Path $S.Data 'conflicts' }
            Mock Get-TaxonomyDir { Join-Path $S.Data 'somewhere/else' }
            try { try { Update-TaxEmbeddings 6>$null 3>$null; '' } catch { $_.Exception.Message } } finally { & $RS { param($v) $script:ModuleParent = $v } $orig }
'@
        # No topic.json: the directory came from the built-in manifest.
        $without = InModuleScope AITriad -Parameters @{ S = $s; RS = (Get-Module RosettaStone); Run = $run } { param($S, $RS, $Run) & ([scriptblock]::Create($Run)) $S $RS }
        $without | Should -BeLike '*is not the built-in AI manifest*there is no topic.json in the data root*Add a topic.json to the data root whose topic.taxonomyDir names the configured directory*'
        $without | Should -Not -BeLike '*Align them*'
        $without | Should -Not -BeLike '*is not the one topic.json names*'
        # With a topic.json that names another directory.
        $m = script:Get-Pack
        [System.IO.File]::WriteAllText((Join-Path $s.Data 'topic.json'), ($m | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
        $with = InModuleScope AITriad -Parameters @{ S = $s; RS = (Get-Module RosettaStone); Run = $run } { param($S, $RS, $Run) & ([scriptblock]::Create($Run)) $S $RS }
        $with | Should -BeLike '*.aitriad.json*is not the one topic.json names*Align them: make taxonomy_dir in .aitriad.json and topic.taxonomyDir in topic.json name the same directory*'
        $with | Should -Not -BeLike '*Add a topic.json*'
        Test-Path (Join-Path $s.Tax 'RAN.txt') | Should -BeFalse -Because 'the loader must not run on either refusal'
    }

    It 'a conflicts directory outside the data root is left out of the context with ONE warning, and the command refuses for want of it' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $s = script:New-Setup 'taxonomy/Origin'
        $outside = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ S = $s; Out = $outside; RS = (Get-Module RosettaStone) } {
            param($S, $Out, $RS)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new(); $script:TopicContextConflictsWarned = [System.Collections.Generic.HashSet[string]]::new()
            $orig = & $RS { $script:ModuleParent }; & $RS { param($v) $script:ModuleParent = $v } $S.Scripts
            Mock Get-DataRoot { $S.Data }
            Mock Get-ConflictsDir { $Out }
            Mock Get-TaxonomyDir { Join-Path $S.Data $S.TaxRel }
            try {
                $script:TopicContextConflictsWarned = [System.Collections.Generic.HashSet[string]]::new()
                $all = @(1..3 | ForEach-Object { Get-AITriadTopicContext 3>&1 } | Where-Object { $_ -is [System.Management.Automation.WarningRecord] -and "$_" -like '*conflicts directory*' })
                $err = try { Update-TaxEmbeddings 6>$null 3>$null; '' } catch { $_.Exception.Message }
                @{ Warnings = $all.Count; Err = $err; Ctx = (Get-AITriadTopicContext 3>$null).ConflictsDir }
            } finally { & $RS { param($v) $script:ModuleParent = $v } $orig }
        }
        $r.Warnings | Should -Be 1
        $r.Ctx | Should -BeNullOrEmpty
        $r.Err | Should -BeLike '*no ConflictsDir*'
        Test-Path (Join-Path $s.Tax 'RAN.txt') | Should -BeFalse
    }

    It 'New-RSTopicContext holds ConflictsDir as PackRoot + a pack-relative value, and refuses one that is not (the same check as topic.taxonomyDir)' {
        $r = InModuleScope RosettaStone -Parameters @{ Pack = (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50) } {
            param($Pack)
            $ok = New-RSTopicContext -Manifest $Pack -DataRoot 'd' -PackRoot 'C:/p' -ConflictsDir 'conf/x'
            $errs = foreach ($v in '/etc/c', 'C:/c', '../c', 'a\b', 'a/../b', "conf`n", 'a/b/c/d/e/f/g') { try { $null = New-RSTopicContext -Manifest $Pack -DataRoot 'd' -PackRoot 'C:/p' -ConflictsDir $v; '' } catch { $_.Exception.Message } }
            $six = (New-RSTopicContext -Manifest $Pack -DataRoot 'd' -PackRoot 'C:/p' -ConflictsDir 'a/b/c/d/e/f').ConflictsDir
            @{ Six = $six; Dir = $ok.ConflictsDir; Errs = @($errs); None = (New-RSTopicContext -Manifest $Pack -DataRoot 'd' -PackRoot 'C:/p').ConflictsDir }
        }
        $r.Dir | Should -Be ([System.IO.Path]::Combine('C:/p', 'conf/x'))
        $r.None | Should -Be ''
        foreach ($e in $r.Errs) { $e | Should -BeLike "*ConflictsDir '*' is not a relative directory inside the pack*" }
        $r.Errs.Count | Should -Be 7
        $r.Six | Should -Be ([System.IO.Path]::Combine('C:/p', 'a/b/c/d/e/f'))
    }

    It 'a taxonomyDir with a trailing line feed, or seven segments, never becomes a context (the manifest check refuses it); six segments are accepted' {
        $r = InModuleScope RosettaStone -Parameters @{ Pack = (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50) } {
            param($Pack)
            $try = { param($v) $Pack['topic']['taxonomyDir'] = $v; try { $null = New-RSTopicContext -Manifest $Pack -DataRoot 'd' -PackRoot 'C:/p'; '' } catch { $_.Exception.Message } }
            @{ Lf = (& $try "taxonomy`n"); Seven = (& $try 'a/b/c/d/e/f/g'); Six = (& $try 'a/b/c/d/e/f') }
        }
        $r.Lf | Should -BeLike '*not a valid topic manifest*topic/taxonomyDir*'
        $r.Seven | Should -BeLike '*not a valid topic manifest*topic/taxonomyDir*'
        $r.Six | Should -Be ''
    }

    It 'the mismatch refusal with no taxonomy directory in the context says (none) and names Update-TaxEmbeddings as its location' {
        $s = script:New-Setup 'taxonomy/Origin'
        $r = InModuleScope AITriad -Parameters @{ S = $s } {
            param($S)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $S.Data }
            Mock Get-ConflictsDir { Join-Path $S.Data 'conflicts' }
            Mock Get-TaxonomyDir { Join-Path $S.Data 'configured' }
            Mock Get-AITriadTopicContext { [pscustomobject]@{ TaxonomyDir = ''; DataRoot = $S.Data } }
            try { Update-TaxEmbeddings 6>$null 3>$null; $null } catch { $_ }
        }
        $r.Exception.Message | Should -BeLike '*(none)*'
        $r.Exception.Message | Should -BeLike '*Location: Update-TaxEmbeddings*'
    }
}
