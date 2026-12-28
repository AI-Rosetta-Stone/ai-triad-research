# Tag: ingestion (t/3653)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization pins for Get-RelevantTaxonomyNodes (t/3653), before its complexity refactor.
.NOTES
    Each scenario runs the command on fixture nodes and is pinned whole: every node returned with its score, or the text;
    every verbose line and warning in order; the error; each mocked call with its arguments; and the metrics it leaves for
    the pipeline. The expected lines are in fixtures/relevant-taxonomy-nodes/expected.txt.
    Python, the batch embedder and the cross-encoder are mocked. The scoring kernel is the real one, except where a
    scenario turns it off.
    Re-record (only on the ORIGINAL code) with $env:RN_RECORD_FILE set to a file path.
#>

BeforeDiscovery {
    $script:ScenarioNames = @(
        'default', 'json', 'context', 'context-one-pov', 'pov-filter', 'no-situations', 'pov-empty-result', 'json-empty', 'context-empty'
        'max-total', 'max-total-below-minimum', 'top-k', 'top-k-equals-count', 'top-k-zero', 'top-k-below-floor', 'min-zero', 'min-one', 'threshold-edge', 'synthetic-top-1'
        'windows-maxsim', 'windows-fusion', 'windows-fusion-top-k', 'windows-fusion-top-k-zero', 'windows-fusion-threshold', 'windows-with-blanks', 'windows-one-unrolled', 'windows-over-vector', 'windows-capped', 'windows-at-cap'
        'kernel-off', 'kernel-off-windows'
        'long-query', 'long-query-partial', 'long-query-none', 'long-query-blank', 'long-query-back-matter', 'query-900', 'query-901'
        'encode', 'encode-2000', 'encode-python3', 'encode-exit-code', 'encode-no-output', 'encode-blank-output', 'encode-bad-json'
        'load-from-disk', 'load-no-synthetic', 'load-missing', 'script-missing', 'script-in-module'
        'pillars-cached', 'pillars-no-nodes-entry', 'no-supersession'
        'rerank', 'rerank-top-n', 'rerank-partial', 'rerank-unknown-id', 'rerank-null', 'rerank-empty', 'rerank-throws', 'rerank-long-query', 'rerank-nothing', 'rerank-off'
    )
}

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot

    $FixtureDir = Join-Path $PSScriptRoot 'fixtures' 'relevant-taxonomy-nodes'
    InModuleScope AITriad -Parameters @{ FixtureDir = $FixtureDir; RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path } {
        param($FixtureDir, $RepoRoot)
        . (Join-Path $FixtureDir 'RelevantTaxonomyNodesFixtures.ps1')
        foreach ($Name in 'New-RnVector', 'New-RnNode', 'Set-RnModuleState', 'New-RnWindows', 'Format-RnText', 'Invoke-RnScenario') {
            Set-Item "function:script:$Name" (Get-Item "function:$Name").ScriptBlock
        }
        # Module functions, not mocks: a mock's body doesn't see the text piped to the command.
        function script:python { $In = @($input) -join ''; $script:RnCalls.Add("PYTHON|$($args -join ' ')|chars=$($In.Length)"); $global:LASTEXITCODE = $script:RnPythonExit; $script:RnPythonOutput }
        function script:python3 { $In = @($input) -join ''; $script:RnCalls.Add("PYTHON3|$($args -join ' ')|chars=$($In.Length)"); $global:LASTEXITCODE = $script:RnPythonExit; $script:RnPythonOutput }
        $script:RnRepoRoot = $RepoRoot
        $script:RnKeep = @{ RepoRoot = $script:RepoRoot; ModuleRoot = $script:ModuleRoot; RagMaxWindows = $script:RagMaxWindows }
    }

    $script:Expected = @{}
    $ExpectedFile = Join-Path $FixtureDir 'expected.txt'
    if (Test-Path $ExpectedFile) {
        $Current = $null
        foreach ($Line in [System.IO.File]::ReadAllLines($ExpectedFile)) {
            if ($Line -match '^### (\S+)$') { $Current = $Matches[1]; $script:Expected[$Current] = [System.Collections.Generic.List[string]]::new() }
            elseif ($Current) { $script:Expected[$Current].Add($Line) }
        }
    }
    if ($env:RN_RECORD_FILE) { [System.IO.File]::WriteAllText($env:RN_RECORD_FILE, '') }
}

AfterAll {
    # Leave no fixture nodes in the module's caches.
    InModuleScope AITriad {
        $script:CachedEmbeddings = $null; $script:CachedSyntheticVectors = $null; $script:PillarNodeIds = $null; $script:LastRAGMetrics = $null
    }
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Get-RelevantTaxonomyNodes characterization (t/3653)' -Tag 'ingestion' {

    BeforeEach {
        InModuleScope AITriad -Parameters @{ Drive = (Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))) } {
            param($Drive)
            $script:RnDrive = $Drive
            $null = New-Item -ItemType Directory -Path $Drive
            $script:RepoRoot = $script:RnKeep.RepoRoot; $script:ModuleRoot = $script:RnKeep.ModuleRoot; $script:RagMaxWindows = $script:RnKeep.RagMaxWindows
            Set-RnModuleState

            Mock Assert-TaxonomyCacheFresh { $script:RnCalls.Add('FRESH') }
            Mock Get-TaxonomyDir { $script:RnDrive }
            Mock Add-StageTiming { $script:RnCalls.Add("TIMING|$Name|measured=$($Milliseconds -gt 0)") }
            Mock Get-Command { [PSCustomObject]@{ Name = 'python' } } -ParameterFilter { "$Name" -eq 'python' }
            Mock Invoke-BatchEmbeddings {
                $script:RnCalls.Add("BATCH|$(@($Texts).Count) texts|$(@($Texts | ForEach-Object { $_.Length }) -join ',')")
                $Out = @{}; $i = 0
                foreach ($T in $Texts) { $Out[$T] = (New-RnWindows)[$i % 3]; $i++ }
                $Out
            }
            Mock Invoke-RerankScoring {
                $script:RnCalls.Add("RERANK|$RerankerModel|query=$($Query.Length)|$(@($Candidates | ForEach-Object { "$($_.id)=$($_.text)" }) -join ' ; ')")
                $i = 0
                foreach ($C in $Candidates) { $i++; [PSCustomObject]@{ id = $C.id; score = [Math]::Round($i * 0.0712345678, 9); raw = $i } }
            }
        }
    }

    It 'does the same as the original: <_>' -ForEach $script:ScenarioNames {
        $Name = $_
        $Actual = @(InModuleScope AITriad -Parameters @{ Name = $Name } {
                param($Name)
                $Q = [double[]]@(1, 0, 0)
                $Base = @{ Query = 'q'; QueryVector = $Q }
                switch ($Name) {
                    'default' { Invoke-RnScenario $Base }
                    'json' { Invoke-RnScenario ($Base + @{ Format = 'json'; MaxTotal = 9 }) }
                    'context' { Invoke-RnScenario ($Base + @{ Format = 'context' }) }
                    'context-one-pov' { Invoke-RnScenario ($Base + @{ Format = 'context'; POV = 'skeptic' }) }
                    'pov-filter' { Invoke-RnScenario ($Base + @{ POV = @('Accelerationist', 'situations') }) }
                    'no-situations' { Invoke-RnScenario ($Base + @{ IncludeSituations = $false }) }
                    'pov-empty-result' { Invoke-RnScenario ($Base + @{ POV = 'situations'; IncludeSituations = $false }) }
                    'json-empty' { Invoke-RnScenario ($Base + @{ POV = 'situations'; IncludeSituations = $false; Format = 'json' }) }
                    'context-empty' { Invoke-RnScenario ($Base + @{ POV = 'situations'; IncludeSituations = $false; Format = 'context' }) }

                    'max-total' { Invoke-RnScenario ($Base + @{ MaxTotal = 11 }) }
                    'max-total-below-minimum' { Invoke-RnScenario ($Base + @{ MaxTotal = 2 }) }
                    'top-k' { Invoke-RnScenario ($Base + @{ TopK = 5; MinPerCategory = 1 }) }
                    'top-k-equals-count' { Invoke-RnScenario ($Base + @{ TopK = 16; MinPerCategory = 1; Threshold = 0.0 }) }
                    'top-k-zero' { Invoke-RnScenario ($Base + @{ TopK = 0; MinPerCategory = 1 }) }
                    'top-k-below-floor' { Invoke-RnScenario ($Base + @{ TopK = 14; MinPerCategory = 0; Threshold = 0.5 }) }
                    'min-zero' { Invoke-RnScenario ($Base + @{ MinPerCategory = 0 }) }
                    'min-one' { Invoke-RnScenario ($Base + @{ MinPerCategory = 1; Threshold = 0.9 }) }
                    'threshold-edge' { Invoke-RnScenario ($Base + @{ MinPerCategory = 0; Threshold = 0.55 }) }
                    'synthetic-top-1' { Invoke-RnScenario ($Base + @{ SyntheticTopN = 1; POV = 'skeptic' }) }

                    'windows-maxsim' { Invoke-RnScenario @{ Query = 'q'; QueryVectors = (New-RnWindows); WindowScoring = 'MaxSim'; TopK = 6; MinPerCategory = 1 } }
                    'windows-fusion' { Invoke-RnScenario @{ Query = 'q'; QueryVectors = (New-RnWindows) } }
                    'windows-fusion-top-k' { Invoke-RnScenario @{ Query = 'q'; QueryVectors = (New-RnWindows); TopK = 4; MinPerCategory = 1 } }
                    'windows-fusion-top-k-zero' { Invoke-RnScenario @{ Query = 'q'; QueryVectors = (New-RnWindows); TopK = 0; MinPerCategory = 0 } }
                    'windows-fusion-threshold' { Invoke-RnScenario @{ Query = 'q'; QueryVectors = (New-RnWindows); Threshold = 0.99; MinPerCategory = 0 } }
                    'windows-with-blanks' { $W = [object[]]::new(4); $W[0] = $Q; $W[2] = [double[]]@(); $W[3] = [double[]]@(0, 1, 0); Invoke-RnScenario @{ Query = 'q'; QueryVectors = $W; MinPerCategory = 1 } }
                    'windows-one-unrolled' { Invoke-RnScenario @{ Query = 'q'; QueryVectors = @([double[]]@(0, 1, 0)); MinPerCategory = 1 } }
                    'windows-over-vector' { Invoke-RnScenario @{ Query = 'q'; QueryVectors = @([double[]]@(0, 1, 0)); QueryVector = $Q; MinPerCategory = 1 } }
                    'windows-capped' {
                        $script:RagMaxWindows = 3
                        $W = [System.Collections.Generic.List[double[]]]::new()
                        foreach ($S in 1, 0.9, 0.7, 0.5, 0.3, 0.2, 0.1) { $W.Add((New-RnVector $S)) }
                        Invoke-RnScenario @{ Query = 'q'; QueryVectors = $W.ToArray(); MinPerCategory = 1; WindowScoring = 'MaxSim' }
                    }
                    'windows-at-cap' { $script:RagMaxWindows = 3; Invoke-RnScenario @{ Query = 'q'; QueryVectors = (New-RnWindows); MinPerCategory = 1 } }

                    'kernel-off' { Mock Initialize-RagKernelType { $null }; Invoke-RnScenario ($Base + @{ MinPerCategory = 1 }) }
                    'kernel-off-windows' { Mock Initialize-RagKernelType { $null }; Invoke-RnScenario @{ Query = 'q'; QueryVectors = (New-RnWindows); MinPerCategory = 1 } }

                    'long-query' { Invoke-RnScenario @{ Query = ('word ' * 500) + 'end.'; MinPerCategory = 1 } }
                    'long-query-partial' { Mock Invoke-BatchEmbeddings { @{ $Texts[1] = [double[]]@(0, 1, 0) } }; Invoke-RnScenario @{ Query = ('word ' * 500) + 'end.'; MinPerCategory = 1 } }
                    'long-query-none' { Mock Invoke-BatchEmbeddings { @{} }; Invoke-RnScenario @{ Query = ('word ' * 500) + 'end.'; MinPerCategory = 1 } }
                    'long-query-blank' { Invoke-RnScenario @{ Query = ' ' * 1000; MinPerCategory = 1 } }
                    'long-query-back-matter' { Invoke-RnScenario @{ Query = "# Body`n" + ('claim ' * 180) + "`n`n## References`nSmith 2020."; MinPerCategory = 1 } }
                    'query-900' { Invoke-RnScenario @{ Query = 'a' * 900; MinPerCategory = 1 } }
                    'query-901' { Invoke-RnScenario @{ Query = 'a' * 901; MinPerCategory = 1 } }

                    'encode' { Invoke-RnScenario @{ Query = 'short'; MinPerCategory = 1 } -PythonOutput '[0, 1, 0]' }
                    'encode-2000' { Mock Invoke-BatchEmbeddings { @{} }; Invoke-RnScenario @{ Query = 'a' * 2000; MinPerCategory = 1 } }
                    'encode-python3' { Mock Get-Command { $null } -ParameterFilter { "$Name" -eq 'python' }; Invoke-RnScenario @{ Query = 'short'; MinPerCategory = 1 } }
                    'encode-exit-code' { Invoke-RnScenario @{ Query = 'short' } -PythonExit 3 }
                    'encode-no-output' { Invoke-RnScenario @{ Query = 'short' } -PythonOutput $null }
                    'encode-blank-output' { Invoke-RnScenario @{ Query = 'short' } -PythonOutput '   ' }
                    'encode-bad-json' { Invoke-RnScenario @{ Query = 'short' } -PythonOutput '[1, "x"]' }

                    { $_ -in 'load-from-disk', 'load-no-synthetic' } {
                        $script:CachedEmbeddings = $null; $script:CachedSyntheticVectors = $null
                        $script:EmbeddingsTimestamp = $null; $script:SyntheticTimestamp = $null
                        '{"nodes":{"acc-beliefs-001":{"vector":[1,0,0]},"saf-desires-001":{"vector":[0.6,0.8,0]},"skp-beliefs-002":{"vector":[0.8,0.6,0]}}}' | Set-Content (Join-Path $script:RnDrive 'embeddings.json')
                        if ($Name -eq 'load-from-disk') {
                            $null = New-Item -ItemType Directory (Join-Path $script:RnDrive 'synthetic')
                            '{"nodes":{"skp-beliefs-002":{"vectors":[[0.6,0.8,0],[0,1,0]]}}}' | Set-Content (Join-Path $script:RnDrive 'synthetic/synthetic_embeddings.json')
                        }
                        Invoke-RnScenario $Base
                        "STATE|embeddings=$($script:CachedEmbeddings.Count)|stamp=$($script:EmbeddingsTimestamp -eq (Get-Item (Join-Path $script:RnDrive 'embeddings.json')).LastWriteTime)|synthetic=$(if ($script:CachedSyntheticVectors) { $script:CachedSyntheticVectors['skp-beliefs-002'].Count })|stamp=$($null -ne $script:SyntheticTimestamp)"
                    }
                    'load-missing' { $script:CachedEmbeddings = $null; Invoke-RnScenario $Base }
                    'script-missing' { $script:RepoRoot = Join-Path $script:RnDrive 'none'; $script:ModuleRoot = $script:RepoRoot; Invoke-RnScenario $Base }
                    'script-in-module' {
                        $script:RepoRoot = Join-Path $script:RnDrive 'none'; $script:ModuleRoot = $script:RnDrive
                        '' | Set-Content (Join-Path $script:RnDrive 'embed_taxonomy.py')
                        Invoke-RnScenario @{ Query = 'short'; MinPerCategory = 1 }
                    }

                    'pillars-cached' { $script:PillarNodeIds = [System.Collections.Generic.HashSet[string]]::new([string[]]@('sit-001')); Invoke-RnScenario ($Base + @{ MinPerCategory = 1 }) }
                    'pillars-no-nodes-entry' { $script:CachedEmbeddings.Remove('saf-beliefs-600'); $script:TaxonomyData['log'] = [PSCustomObject]@{ entries = @() }; Invoke-RnScenario ($Base + @{ MinPerCategory = 1 }) }
                    'no-supersession' { $script:TaxonomySupersession = $null; Invoke-RnScenario ($Base + @{ MinPerCategory = 1 }) }

                    'rerank' { Invoke-RnScenario ($Base + @{ CrossEncoderRerank = $true; RerankerModel = 'model-x' }) }
                    'rerank-top-n' { Invoke-RnScenario ($Base + @{ CrossEncoderRerank = $true; RerankTopN = 3 }) }
                    'rerank-partial' { Mock Invoke-RerankScoring { [PSCustomObject]@{ id = 'acc-intentions-001'; score = 0.9; raw = 1 } }; Invoke-RnScenario ($Base + @{ CrossEncoderRerank = $true; RerankTopN = 4 }) }
                    'rerank-unknown-id' { Mock Invoke-RerankScoring { [PSCustomObject]@{ id = 'gone-001'; score = 0.99; raw = 1 }; [PSCustomObject]@{ id = 'sit-001'; score = 0.5; raw = 1 } }; Invoke-RnScenario ($Base + @{ CrossEncoderRerank = $true; RerankTopN = 4 }) }
                    'rerank-null' { Mock Invoke-RerankScoring { $null }; Invoke-RnScenario ($Base + @{ CrossEncoderRerank = $true }) }
                    'rerank-empty' { Mock Invoke-RerankScoring { , @() }; Invoke-RnScenario ($Base + @{ CrossEncoderRerank = $true }) }
                    'rerank-throws' { Mock Invoke-RerankScoring { throw 'boom' }; Invoke-RnScenario ($Base + @{ CrossEncoderRerank = $true }) }
                    'rerank-long-query' { Invoke-RnScenario @{ Query = 'a' * 2001; QueryVector = $Q; CrossEncoderRerank = $true; RerankTopN = 2 } }
                    'rerank-nothing' { Invoke-RnScenario ($Base + @{ CrossEncoderRerank = $true; POV = 'situations'; IncludeSituations = $false }) }
                    'rerank-off' { Invoke-RnScenario ($Base + @{ RerankTopN = 3 }) }
                }
            })

        if ($env:RN_RECORD_FILE) {
            [System.IO.File]::AppendAllText($env:RN_RECORD_FILE, "### $Name`n" + (($Actual | ForEach-Object { "$_`n" }) -join ''))
            Set-ItResult -Skipped -Because 'recording'
            return
        }
        $script:Expected.ContainsKey($Name) | Should -BeTrue -Because 'every scenario has expected lines'
        ($Actual -join "`n") | Should -BeExactly ($script:Expected[$Name] -join "`n")
    }
}
