# Tag: unit (t/2075 step 3, Update-RSTaxEmbeddings called directly)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Update-RSTaxEmbeddings called DIRECTLY with a New-RSTopicContext context for a non-AI pack and a stub loader (TL t/2075#20, Quality p/43#689):
    the loader's exact arguments, which repo each git call targets, the commit result messages, and the failure texts.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: never the real data root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "rsute-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $d }
    function script:Get-Py { if (Get-Command python -ErrorAction SilentlyContinue) { 'python' } elseif (Get-Command python3 -ErrorAction SilentlyContinue) { 'python3' } else { $null } }
    function script:Get-ZooPack {
        $m = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
        $m['topic']['id'] = 'zoo'; $m['topic']['taxonomyDir'] = 'zoo/tax'; $m
    }
    # A pack for topic 'zoo' (NOT the AI topic) with a stub loader that records its arguments and writes embeddings.json where --taxonomy-dir says.
    function script:New-Zoo([string]$LoaderBody) {
        $root = script:New-Dir
        $scripts = Join-Path $root 'scripts'; $data = Join-Path $root 'data'
        New-Item -ItemType Directory -Path $scripts, (Join-Path $data 'zoo/tax'), (Join-Path $data 'zoo/conf') -Force | Out-Null
        $body = if ($LoaderBody) { $LoaderBody } else { "import sys, os`nd = sys.argv[sys.argv.index('--taxonomy-dir') + 1]`nopen(os.path.join(d, 'ARGS.txt'), 'w').write('\n'.join(sys.argv[1:]))`nopen(os.path.join(d, 'embeddings.json'), 'w').write('{}')`n" }
        Set-Content -Path (Join-Path $scripts 'embed_taxonomy.py') -Value $body -Encoding utf8
        @{ Root = $root; Scripts = $scripts; Data = $data; Tax = (Join-Path $data 'zoo/tax'); Conf = (Join-Path $data 'zoo/conf') }
    }
}

Describe 'Update-RSTaxEmbeddings with a non-AI context (TL t/2075#20)' -Tag 'unit' {
    It 'passes the loader exactly its own pack''s two directories, each after its option name, and no AI-topic path appears' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $z = script:New-Zoo $null
        $r = InModuleScope RosettaStone -Parameters @{ Z = $z; M = (script:Get-ZooPack) } {
            param($Z, $M)
            $orig = $script:ModuleParent; $script:ModuleParent = $Z.Scripts
            try {
                $ctx = New-RSTopicContext -Manifest $M -DataRoot $Z.Data -PackRoot $Z.Data -ConflictsDir 'zoo/conf'
                Update-RSTaxEmbeddings -TopicContext $ctx -AutoCommit:$false 6>$null
            } finally { $script:ModuleParent = $orig }
        }
        $given = @((Get-Content -LiteralPath (Join-Path $z.Tax 'ARGS.txt')) | Where-Object { $_ })
        # t/2223: after the taxonomy directory come the manifest's camp files (key=file), its situations file and its policy file, each after an option name, then the subcommand.
        $given.Count | Should -Be 15
        $given[0] | Should -Be '--taxonomy-dir'
        [System.IO.Path]::GetFullPath($given[1]) | Should -Be ([System.IO.Path]::GetFullPath($z.Tax))
        @($given[2..7]) | Should -Be @('--camp-file', 'accelerationist=accelerationist.json', '--camp-file', 'safetyist=safetyist.json', '--camp-file', 'skeptic=skeptic.json')
        @($given[8..11]) | Should -Be @('--situations-file', 'situations.json', '--policy-file', 'policy_actions.json')
        $given[12] | Should -Be 'generate'
        $given[13] | Should -Be '--conflicts-dir'
        [System.IO.Path]::GetFullPath($given[14]) | Should -Be ([System.IO.Path]::GetFullPath($z.Conf))
        ($given -join "`n") | Should -Not -BeLike '*Origin*' -Because 'no AI-topic path (taxonomy/Origin) reaches the loader'
    }
}

Describe 'Update-RSTaxEmbeddings names the loader''s files from the manifest (t/2223)' -Tag 'unit' {
    It 'a camp file not named after its key, a situations file not named situations.json and a policy module that is OFF reach the loader as named' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $z = script:New-Zoo $null
        $m = script:Get-ZooPack
        $m['camps'][0]['taxonomyFile'] = 'red_file.json'
        $m['situations']['file'] = 'places.json'
        $m['modules']['policyActions']['enabled'] = $false
        InModuleScope RosettaStone -Parameters @{ Z = $z; M = $m } {
            param($Z, $M)
            $orig = $script:ModuleParent; $script:ModuleParent = $Z.Scripts
            try {
                $ctx = New-RSTopicContext -Manifest $M -DataRoot $Z.Data -PackRoot $Z.Data -ConflictsDir 'zoo/conf'
                Update-RSTaxEmbeddings -TopicContext $ctx -AutoCommit:$false 6>$null
            } finally { $script:ModuleParent = $orig }
        }
        $given = @((Get-Content -LiteralPath (Join-Path $z.Tax 'ARGS.txt')) | Where-Object { $_ })
        @($given[2..13]) | Should -Be @('--camp-file', 'accelerationist=red_file.json', '--camp-file', 'safetyist=safetyist.json', '--camp-file', 'skeptic=skeptic.json', '--situations-file', 'places.json', '--no-policy', 'generate', '--conflicts-dir', $given[13])
        $given -contains '--policy-file' | Should -BeFalse
    }
}

Describe 'Update-RSTaxEmbeddings git calls and results (Quality p/43#689)' -Tag 'unit' {
    BeforeEach { $script:Z = script:New-Zoo $null }

    It 'runs all four git calls against the context''s DataRoot with -C, not the PackRoot and not the current directory' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $calls = InModuleScope RosettaStone -Parameters @{ Z = $script:Z; M = (script:Get-ZooPack) } {
            param($Z, $M)
            $orig = $script:ModuleParent; $script:ModuleParent = $Z.Scripts
            $global:RsuteGit = [System.Collections.Generic.List[string]]::new()
            Mock git -MockWith {
                $global:LASTEXITCODE = 0
                $global:RsuteGit.Add(($args -join '|'))
                if ($args -contains 'rev-parse') { return 'true' }
                if ($args -contains 'status') { return ' M x' }
                $null
            }
            try {
                # DataRoot (the git repo) differs from PackRoot (a folder inside it).
                $pack = Join-Path $Z.Data 'zoo'
                $M['topic']['taxonomyDir'] = 'tax'
                $ctx = New-RSTopicContext -Manifest $M -DataRoot $Z.Data -PackRoot $pack -ConflictsDir 'conf'
                Update-RSTaxEmbeddings -TopicContext $ctx 6>$null
                @($global:RsuteGit)
            } finally { $script:ModuleParent = $orig; Remove-Variable RsuteGit -Scope Global -ErrorAction SilentlyContinue }
        }
        $calls.Count | Should -Be 4
        foreach ($verb in 'rev-parse', 'status', 'add', 'commit') {
            $c = @($calls | Where-Object { $_ -like "*|$verb|*" -or $_ -like "*|$verb" })
            $c.Count | Should -Be 1 -Because "one $verb call"
            $c[0] | Should -BeLike "-C|$($Z.Data)|*" -Because "$verb targets the data repo with -C"
        }
        @($calls | Where-Object { $_ -like '*|status|*' })[0] | Should -BeLike '*|--porcelain|*zoo*tax*embeddings.json'
        @($calls | Where-Object { $_ -like '*|commit|*' })[0] | Should -BeLike '*|-m|chore(embed): auto-commit embeddings `[Update-TaxEmbeddings`]*Co-Authored-By: PowerShell (Orca)*'
    }

    It 'a commit that succeeds says so; a commit that fails warns that the file is staged but uncommitted' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $r = InModuleScope RosettaStone -Parameters @{ Z = $script:Z; M = (script:Get-ZooPack) } {
            param($Z, $M)
            $orig = $script:ModuleParent; $script:ModuleParent = $Z.Scripts
            try {
                $ctx = New-RSTopicContext -Manifest $M -DataRoot $Z.Data -PackRoot $Z.Data -ConflictsDir 'zoo/conf'
                $out = @{}
                foreach ($code in 0, 1) {
                    $global:RsuteCode = $code
                    Mock git -MockWith {
                        if ($args -contains 'rev-parse') { $global:LASTEXITCODE = 0; return 'true' }
                        if ($args -contains 'status') { $global:LASTEXITCODE = 0; return ' M x' }
                        if ($args -contains 'commit') { $global:LASTEXITCODE = $global:RsuteCode; return $null }
                        $global:LASTEXITCODE = 0; $null
                    }
                    $out[$code] = @(Update-RSTaxEmbeddings -TopicContext $ctx 6>&1 3>&1 | ForEach-Object { "$_" })
                }
                $out
            } finally { $script:ModuleParent = $orig; Remove-Variable RsuteCode -Scope Global -ErrorAction SilentlyContinue }
        }
        ($r[0] -join "`n") | Should -BeLike "*AutoCommit: committed embeddings.json to '$($script:Z.Data)'.*"
        ($r[0] -join "`n") | Should -Not -BeLike '*commit failed*'
        ($r[1] -join "`n") | Should -BeLike "*-AutoCommit commit failed (git exit 1)*staged but uncommitted*git -C `"$($script:Z.Data)`" commit*"
        ($r[1] -join "`n") | Should -Not -BeLike '*AutoCommit: committed*'
    }

    It 'the skips say why: git absent, not a work tree, embeddings.json missing, unchanged' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $r = InModuleScope RosettaStone -Parameters @{ Z = $script:Z; M = (script:Get-ZooPack) } {
            param($Z, $M)
            $orig = $script:ModuleParent; $script:ModuleParent = $Z.Scripts
            try {
                $ctx = New-RSTopicContext -Manifest $M -DataRoot $Z.Data -PackRoot $Z.Data -ConflictsDir 'zoo/conf'
                $o = @{}
                Mock Get-Command { $null } -ParameterFilter { $Name -eq 'git' }
                $o.NoGit = @(Update-RSTaxEmbeddings -TopicContext $ctx 6>&1 3>&1 | ForEach-Object { "$_" })
                Mock Get-Command { 'git' } -ParameterFilter { $Name -eq 'git' }
                Mock git -MockWith { $global:LASTEXITCODE = 0; if ($args -contains 'rev-parse') { return 'true' }; if ($args -contains 'status') { return '' }; $null }
                $o.Unchanged = @(Update-RSTaxEmbeddings -TopicContext $ctx 6>&1 3>&1 | ForEach-Object { "$_" })
                Remove-Item (Join-Path $Z.Tax 'embeddings.json') -Force
                Set-Content -Path (Join-Path $Z.Scripts 'embed_taxonomy.py') -Value 'import sys; sys.exit(0)' -Encoding utf8
                $o.Missing = @(Update-RSTaxEmbeddings -TopicContext $ctx 6>&1 3>&1 | ForEach-Object { "$_" })
                $o
            } finally { $script:ModuleParent = $orig }
        }
        ($r.NoGit -join "`n") | Should -BeLike '*Update-RSTaxEmbeddings: -AutoCommit skipped*git not found on PATH*t/2753*'
        ($r.Unchanged -join "`n") | Should -BeLike '*AutoCommit: embeddings.json unchanged*nothing to commit.*'
        ($r.Missing -join "`n") | Should -BeLike "*-AutoCommit skipped*embeddings.json not found at '$([System.IO.Path]::Combine($script:Z.Tax, 'embeddings.json'))'.*"
    }

    It 'prints the progress lines, and a loader failure carries the traceback, the install hint, and a run-it-yourself hint WITH the context''s directories' {
        if (-not (script:Get-Py)) { Set-ItResult -Skipped -Because 'python missing on PATH'; return }
        $z = script:New-Zoo "import sys`nsys.stderr.write('TRACE_MARKER_X\n')`nsys.exit(3)`n"
        $r = InModuleScope RosettaStone -Parameters @{ Z = $z; M = (script:Get-ZooPack) } {
            param($Z, $M)
            $orig = $script:ModuleParent; $script:ModuleParent = $Z.Scripts
            try {
                $ctx = New-RSTopicContext -Manifest $M -DataRoot $Z.Data -PackRoot $Z.Data -ConflictsDir 'zoo/conf'
                $err = try { Update-RSTaxEmbeddings -TopicContext $ctx 6>$null; '' } catch { $_.Exception.Message }
                $empty = New-Item -ItemType File -Path (Join-Path $Z.Scripts 'e.py') -Force
                Set-Content -Path (Join-Path $Z.Scripts 'embed_taxonomy.py') -Value 'import sys; sys.exit(4)' -Encoding utf8
                $err2 = try { Update-RSTaxEmbeddings -TopicContext $ctx 6>$null; '' } catch { $_.Exception.Message }
                Set-Content -Path (Join-Path $Z.Scripts 'embed_taxonomy.py') -Value 'import sys; sys.exit(0)' -Encoding utf8
                $ok = @(Update-RSTaxEmbeddings -TopicContext $ctx -AutoCommit:$false 6>&1 | ForEach-Object { "$_" })
                @{ Err = $err; Err2 = $err2; Ok = $ok }
            } finally { $script:ModuleParent = $orig }
        }
        $r.Err | Should -BeLike '*Goal:     Regenerate taxonomy/embeddings.json from the POV JSON files*embed_taxonomy.py generate exited with code 3. Python stderr (verbatim):*TRACE_MARKER_X*Location: Update-RSTaxEmbeddings -> *embed_taxonomy.py generate*'
        $r.Err | Should -BeLike '*Read the Python traceback above*pip install sentence-transformers==4.1.0*--taxonomy-dir "*" --camp-file accelerationist=accelerationist.json * --situations-file situations.json --policy-file policy_actions.json generate --conflicts-dir "*"*'
        $r.Err2 | Should -BeLike '*exited with code 4 (no stderr was captured from the Python subprocess).*'
        ($r.Ok -join "`n") | Should -BeLike '*Generating taxonomy embeddings...*Embeddings updated successfully.*'
    }

    It 'a context with an invalid manifest, no TaxonomyDir, and no ConflictsDir each refuse with their own named message' {
        $r = InModuleScope RosettaStone -Parameters @{ Z = $script:Z; M = (script:Get-ZooPack) } {
            param($Z, $M)
            $bad = New-RSTopicContext -Manifest $M -DataRoot $Z.Data -PackRoot $Z.Data -ConflictsDir 'zoo/conf' -ValidityProblem 'because'
            $noTax = New-RSTopicContext -Manifest $M -DataRoot $Z.Data -ConflictsDir 'zoo/conf'
            $noConf = New-RSTopicContext -Manifest $M -DataRoot $Z.Data -PackRoot $Z.Data
            @{
                Bad = $(try { Update-RSTaxEmbeddings -TopicContext $bad 6>$null; '' } catch { $_.Exception.Message })
                A = $(try { Update-RSTaxEmbeddings -TopicContext $noTax 6>$null; '' } catch { $_.Exception.Message })
                B = $(try { Update-RSTaxEmbeddings -TopicContext $noConf 6>$null; '' } catch { $_.Exception.Message })
            }
        }
        $r.Bad | Should -BeLike "*Write topic data with Update-RSTaxEmbeddings*invalid manifest*because*"
        $r.A | Should -BeLike "*Goal:     Regenerate taxonomy/embeddings.json from the POV JSON files*Error:    The topic context has no TaxonomyDir, so the embedding loader would have to guess*Location: Update-RSTaxEmbeddings*Build the context with a TaxonomyDir*"
        $r.B | Should -BeLike "*The topic context has no ConflictsDir*Build the context with a ConflictsDir*"
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
