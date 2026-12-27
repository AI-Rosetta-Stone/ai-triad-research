# Tag: enrichment (t/1186)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
}

Describe 'Invoke-VernacularBatch' -Tag 'enrichment' {

    It 'Is exported from the module' {
        Get-Command Invoke-VernacularBatch -Module AITriad -ErrorAction Stop | Should -Not -BeNullOrEmpty
    }

    It 'Has Concurrency parameter with ValidateRange' {
        Import-Module $ModulePath -Force -WarningAction SilentlyContinue
        $cmd = Get-Command Invoke-VernacularBatch -Module AITriad
        $cmd.Parameters.ContainsKey('Concurrency') | Should -Be $true
        $validate = @($cmd.Parameters['Concurrency'].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateRangeAttribute] })
        @($validate).Count | Should -Be 1
    }

    It 'Has CheckpointEvery parameter (incremental writes survive an interrupted run)' {
        $cmd = Get-Command Invoke-VernacularBatch -Module AITriad
        $cmd.Parameters.ContainsKey('CheckpointEvery') | Should -Be $true
        @($cmd.Parameters['CheckpointEvery'].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateRangeAttribute] }).Count | Should -Be 1
    }

    It 'Has Force switch parameter' {
        $cmd = Get-Command Invoke-VernacularBatch -Module AITriad
        $cmd.Parameters.ContainsKey('Force') | Should -Be $true
        $cmd.Parameters['Force'].SwitchParameter | Should -Be $true
    }

    It 'Supports ShouldProcess (WhatIf/Confirm)' {
        $cmd = Get-Command Invoke-VernacularBatch -Module AITriad
        $cmd.Parameters.ContainsKey('WhatIf') | Should -Be $true
        $cmd.Parameters.ContainsKey('Confirm') | Should -Be $true
    }

    It 'Throws ActionableError when TaxonomyPath does not exist' {
        InModuleScope AITriad {
            { Invoke-VernacularBatch -TaxonomyPath '/nonexistent/path/xyz' } | Should -Throw
        }
    }
}

Describe 'Invoke-VernacularBatch Skip Logic' -Tag 'enrichment' {

    BeforeAll {
        $script:TempDir = Join-Path ([System.IO.Path]::GetTempPath()) "vernacular-test-$(Get-Random)"
        New-Item -ItemType Directory -Path $script:TempDir -Force | Out-Null

        $script:TaxData = [PSCustomObject]@{
            _schema_version = '3.0'
            pov             = 'test'
            nodes           = @(
                [PSCustomObject]@{ id = 'test-001'; description = 'A sufficiently long description for testing that exceeds twenty characters' }
                [PSCustomObject]@{ id = 'test-002'; description = '' }
                [PSCustomObject]@{ id = 'test-003'; description = 'Short' }
                [PSCustomObject]@{ id = 'test-004'; description = '[DEPRECATED] This node has been deprecated and should be skipped entirely' }
                [PSCustomObject]@{ id = 'test-005'; description = 'Another valid description that is long enough for processing'; plain_description = 'Already generated'; plain_description_version = 'flash-lite:v2' }
                [PSCustomObject]@{ id = 'test-006'; description = 'Valid node with stale version tag that should be regenerated'; plain_description = 'Old text'; plain_description_version = 'old-version:v0' }
                [PSCustomObject]@{ id = 'test-007'; description = $null }
            )
        }

        $script:TaxData | ConvertTo-Json -Depth 10 |
            Set-Content -Path (Join-Path $script:TempDir 'accelerationist.json') -Encoding UTF8
    }

    AfterAll {
        if (Test-Path $script:TempDir) { Remove-Item $script:TempDir -Recurse -Force }
    }

    It 'Skips nodes with empty description' {
        InModuleScope AITriad -Parameters @{ Dir = $script:TempDir } {
            param($Dir)
            Mock Invoke-AIApi -MockWith {
                [PSCustomObject]@{ Text = 'Plain version of the description.' }
            }
            $result = Invoke-VernacularBatch -TaxonomyPath $Dir -Confirm:$false
            $result.Skipped | Should -BeGreaterOrEqual 1
        }
    }

    It 'Skips nodes with short description (< 20 chars)' {
        InModuleScope AITriad -Parameters @{ Dir = $script:TempDir } {
            param($Dir)
            Mock Invoke-AIApi -MockWith {
                [PSCustomObject]@{ Text = 'Plain version.' }
            }
            $result = Invoke-VernacularBatch -TaxonomyPath $Dir -Confirm:$false
            $result.Skipped | Should -BeGreaterOrEqual 2
        }
    }

    It 'Skips deprecated nodes' {
        InModuleScope AITriad -Parameters @{ Dir = $script:TempDir } {
            param($Dir)
            Mock Invoke-AIApi -MockWith {
                [PSCustomObject]@{ Text = 'Plain version.' }
            }
            $result = Invoke-VernacularBatch -TaxonomyPath $Dir -Confirm:$false
            $result.Skipped | Should -BeGreaterOrEqual 3
        }
    }

    It 'Skips nodes with up-to-date plain_description' {
        InModuleScope AITriad -Parameters @{ Dir = $script:TempDir } {
            param($Dir)
            Mock Invoke-AIApi -MockWith {
                [PSCustomObject]@{ Text = 'Plain version.' }
            }
            $result = Invoke-VernacularBatch -TaxonomyPath $Dir -Confirm:$false
            $result.Skipped | Should -BeGreaterOrEqual 4
        }
    }

    It 'Identifies stale-version nodes for processing (not skipped)' {
        InModuleScope AITriad -Parameters @{ Dir = $script:TempDir } {
            param($Dir)
            # Re-create test data (prior tests may have modified the file)
            $TaxData = [PSCustomObject]@{
                _schema_version = '3.0'; pov = 'test'
                nodes = @(
                    [PSCustomObject]@{ id = 'test-001'; description = 'A sufficiently long description for testing that exceeds twenty characters' }
                    [PSCustomObject]@{ id = 'test-002'; description = '' }
                    [PSCustomObject]@{ id = 'test-003'; description = 'Short' }
                    [PSCustomObject]@{ id = 'test-004'; description = '[DEPRECATED] This node has been deprecated and should be skipped entirely' }
                    [PSCustomObject]@{ id = 'test-005'; description = 'Another valid description that is long enough for processing'; plain_description = 'Already generated'; plain_description_version = 'flash-lite:v2' }
                    [PSCustomObject]@{ id = 'test-006'; description = 'Valid node with stale version tag that should be regenerated'; plain_description = 'Old text'; plain_description_version = 'old-version:v0' }
                    [PSCustomObject]@{ id = 'test-007'; description = $null }
                )
            }
            $TaxData | ConvertTo-Json -Depth 10 |
                Set-Content -Path (Join-Path $Dir 'accelerationist.json') -Encoding UTF8

            $result = Invoke-VernacularBatch -TaxonomyPath $Dir -Confirm:$false
            # test-006 has stale version → should be processed (Generated or Failed), not skipped
            # test-001 also processed (no plain_description at all)
            ($result.Generated + $result.Failed) | Should -Be 2
        }
    }

    It 'Force flag submits already-current nodes for processing' {
        InModuleScope AITriad {
            $forceDir = Join-Path ([System.IO.Path]::GetTempPath()) "vernacular-force-$(Get-Random)"
            New-Item -ItemType Directory -Path $forceDir -Force | Out-Null
            try {
                $TaxData = [PSCustomObject]@{
                    _schema_version = '3.0'; pov = 'test'
                    nodes = @(
                        [PSCustomObject]@{ id = 'f-001'; description = 'A sufficiently long description for testing force mode behavior'; plain_description = 'Already done'; plain_description_version = 'flash-lite:v2' }
                    )
                }
                $TaxData | ConvertTo-Json -Depth 10 |
                    Set-Content -Path (Join-Path $forceDir 'accelerationist.json') -Encoding UTF8

                $noForce = Invoke-VernacularBatch -TaxonomyPath $forceDir -Confirm:$false
                # Without Force, up-to-date node is skipped
                $noForce.Skipped | Should -Be 1
                ($noForce.Generated + $noForce.Failed) | Should -Be 0

                # Re-create the file (previous run may have modified it)
                $TaxData | ConvertTo-Json -Depth 10 |
                    Set-Content -Path (Join-Path $forceDir 'accelerationist.json') -Encoding UTF8

                $withForce = Invoke-VernacularBatch -TaxonomyPath $forceDir -Force -Confirm:$false
                # With Force, the node is processed (Generated or Failed)
                ($withForce.Generated + $withForce.Failed) | Should -Be 1
                $withForce.Skipped | Should -Be 0
            } finally {
                Remove-Item $forceDir -Recurse -Force
            }
        }
    }

    It 'Returns zero generated when all nodes skipped' {
        InModuleScope AITriad {
            $emptyDir = Join-Path ([System.IO.Path]::GetTempPath()) "vernacular-empty-$(Get-Random)"
            New-Item -ItemType Directory -Path $emptyDir -Force | Out-Null
            try {
                $TaxData = [PSCustomObject]@{
                    _schema_version = '3.0'; pov = 'test'
                    nodes = @(
                        [PSCustomObject]@{ id = 'test-x'; description = '' }
                        [PSCustomObject]@{ id = 'test-y'; description = 'Too short' }
                    )
                }
                $TaxData | ConvertTo-Json -Depth 10 |
                    Set-Content -Path (Join-Path $emptyDir 'accelerationist.json') -Encoding UTF8
                $result = Invoke-VernacularBatch -TaxonomyPath $emptyDir -Confirm:$false
                $result.Generated | Should -Be 0
                $result.Skipped | Should -Be 2
            } finally {
                Remove-Item $emptyDir -Recurse -Force
            }
        }
    }

    It 'WhatIf does not modify files' {
        InModuleScope AITriad {
            $whatIfDir = Join-Path ([System.IO.Path]::GetTempPath()) "vernacular-whatif-$(Get-Random)"
            New-Item -ItemType Directory -Path $whatIfDir -Force | Out-Null
            try {
                $TaxData = [PSCustomObject]@{
                    _schema_version = '3.0'; pov = 'test'
                    nodes = @(
                        [PSCustomObject]@{ id = 'wi-001'; description = 'A sufficiently long description for testing WhatIf mode behavior' }
                    )
                }
                $FilePath = Join-Path $whatIfDir 'accelerationist.json'
                $TaxData | ConvertTo-Json -Depth 10 | Set-Content -Path $FilePath -Encoding UTF8
                $before = Get-Content $FilePath -Raw

                Invoke-VernacularBatch -TaxonomyPath $whatIfDir -WhatIf

                $after = Get-Content $FilePath -Raw
                $after | Should -Be $before
            } finally {
                Remove-Item $whatIfDir -Recurse -Force
            }
        }
    }
}

Describe 'Module Manifest - VernacularBatch' -Tag 'enrichment' {

    It 'FunctionsToExport includes Invoke-VernacularBatch' {
        $manifestPath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1'
        $manifest = Test-ModuleManifest -Path $manifestPath
        $manifest.ExportedFunctions.Keys | Should -Contain 'Invoke-VernacularBatch'
    }
}

Describe 'Invoke-VernacularBatch hand-edited marker (t/1897)' -Tag 'enrichment' {

    BeforeAll {
        $script:HDir = Join-Path ([System.IO.Path]::GetTempPath()) "vernacular-hand-$(Get-Random)"
        New-Item -ItemType Directory -Path $script:HDir -Force | Out-Null
        $script:HFile = Join-Path $script:HDir 'accelerationist.json'
        $script:HData = [PSCustomObject]@{
            _schema_version = '3.0'; pov = 'test'
            nodes = @(
                # stale version AND hand-edited: a version bump must not regenerate it
                [PSCustomObject]@{ id = 'h-001'; description = 'A sufficiently long description for the human-edited marker test'; plain_description = 'Fixed by hand'; plain_description_version = 'old-version'; plain_description_provenance = 'human-edited' }
                [PSCustomObject]@{ id = 'h-002'; description = 'A sufficiently long description for the agent-corrected marker test'; plain_description = 'Fixed by an agent'; plain_description_version = 'old-version'; plain_description_provenance = 'agent-corrected' }
                # an ai-generated marker is NOT protected
                [PSCustomObject]@{ id = 'h-003'; description = 'A sufficiently long description for the ai-generated marker test'; plain_description = 'Machine text'; plain_description_version = 'old-version'; plain_description_provenance = 'ai-generated' }
            )
        }
    }
    BeforeEach { $script:HData | ConvertTo-Json -Depth 10 | Set-Content -Path $script:HFile -Encoding UTF8 }
    AfterAll { if (Test-Path $script:HDir) { Remove-Item $script:HDir -Recurse -Force } }

    It 'skips human-edited and agent-corrected nodes even when their version tag is stale, says so, and leaves the file bytes alone' {
        $before = (Get-FileHash -LiteralPath $script:HFile).Hash
        $out = InModuleScope AITriad -Parameters @{ Dir = $script:HDir } {
            Mock Invoke-AIApi { throw 'no call expected for a marked node' }
            $r = Invoke-VernacularBatch -TaxonomyPath $Dir -Id 'h-001', 'h-002' -Confirm:$false 6>&1
            [pscustomobject]@{ R = @($r | Where-Object { $_.PSObject.Properties['SkippedHandEdited'] })[0]; Text = ($r | Where-Object { $_ -is [System.Management.Automation.InformationRecord] } | ForEach-Object { "$_" }) -join "`n" }
        }
        $out.R.SkippedHandEdited | Should -Be 2
        $out.R.Skipped | Should -Be 3   # the 2 marked nodes plus h-003, filtered out by -Id
        ($out.R.Generated + $out.R.Failed) | Should -Be 0
        $out.Text | Should -BeLike '*skipped 2 node(s)*hand-edited*-Force*'
        (Get-FileHash -LiteralPath $script:HFile).Hash | Should -Be $before
    }
    It 'does not protect a node marked ai-generated' {
        $r = InModuleScope AITriad -Parameters @{ Dir = $script:HDir } { Invoke-VernacularBatch -TaxonomyPath $Dir -Id 'h-003' -Confirm:$false }
        $r.SkippedHandEdited | Should -Be 0
        ($r.Generated + $r.Failed) | Should -Be 1
    }
    It '-Force submits the hand-edited nodes for processing' {
        $r = InModuleScope AITriad -Parameters @{ Dir = $script:HDir } { Invoke-VernacularBatch -TaxonomyPath $Dir -Id 'h-001' -Force -Confirm:$false 3>$null }
        $r.SkippedHandEdited | Should -Be 0
        ($r.Generated + $r.Failed) | Should -Be 1
    }
    It '-WhatIf counts the hand-edited nodes it would skip, and under -Force says how many it would overwrite' {
        $res = InModuleScope AITriad -Parameters @{ Dir = $script:HDir } {
            $plain = Invoke-VernacularBatch -TaxonomyPath $Dir -Id 'h-001', 'h-002', 'h-003' -WhatIf 6>&1 3>$null
            $forced = Invoke-VernacularBatch -TaxonomyPath $Dir -Id 'h-001', 'h-002' -Force -WhatIf 6>&1 3>$null
            [pscustomobject]@{ Plain = (($plain | ForEach-Object { "$_" }) -join "`n"); Forced = (($forced | ForEach-Object { "$_" }) -join "`n") }
        }
        $res.Plain | Should -BeLike '*skipped 2 (of which 2 hand-edited)*'
        $res.Forced | Should -BeLike '*2 hand-edited node(s) would be OVERWRITTEN by -Force*'
    }

    It 'the edit list for an overwritten hand-edited node warns and flips its provenance to ai-generated; an unmarked node gets no provenance edit' {
        $res = InModuleScope AITriad {
            $w = $null
            $e = @(New-VernacularEditList -FileResults ([ordered]@{ 'h-001' = 'new text'; 'h-003' = 'other' }) -MarkedIds @{ 'h-001' = 'human-edited' } -Version 'v2' -WarningVariable w -WarningAction SilentlyContinue)
            [pscustomobject]@{ E = $e; W = "$w" }
        }
        @($res.E).Count | Should -Be 5
        ($res.E | Where-Object { $_.NodeId -eq 'h-001' -and $_.Field -eq 'plain_description' }).Value | Should -Be 'new text'
        ($res.E | Where-Object { $_.NodeId -eq 'h-003' -and $_.Field -eq 'plain_description' }).Value | Should -Be 'other'
        @($res.E | Where-Object { $_.Field -eq 'plain_description_provenance' }).Count | Should -Be 1
        ($res.E | Where-Object { $_.Field -eq 'plain_description_provenance' }).NodeId | Should -Be 'h-001'
        ($res.E | Where-Object { $_.Field -eq 'plain_description_provenance' }).Value | Should -Be 'ai-generated'
        ($res.E | Where-Object { $_.NodeId -eq 'h-003' -and $_.Field -eq 'plain_description_version' }).Value | Should -Be 'v2'
        $res.W | Should -BeLike '*human-edited*h-001*ai-generated*'
        $res.W | Should -Not -BeLike '*h-003*'
    }
}

Describe 'Invoke-VernacularBatch end to end through a fake local model server (t/1897, Quality must-adds)' -Tag 'enrichment' {
    # ForEach-Object -Parallel runs each call in a fresh runspace, so a Pester mock never reaches it. A tiny Ollama-shaped HTTP server on a loopback port does:
    # /api/tags lists one model and /v1/chat/completions answers 'FAKE PLAIN TEXT'. The batch finds it through OLLAMA_HOST.
    BeforeAll {
        $probe = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0); $probe.Start(); $script:Port = ([System.Net.IPEndPoint]$probe.LocalEndpoint).Port; $probe.Stop()
        $script:Job = Start-Job -ArgumentList $script:Port -ScriptBlock {
            param($port)
            $l = [System.Net.HttpListener]::new(); $l.Prefixes.Add("http://127.0.0.1:$port/"); $l.Start()
            while ($l.IsListening) {
                $c = $l.GetContext(); $path = $c.Request.Url.AbsolutePath
                $body = if ($path -like '*/api/tags') { '{"models":[{"name":"fake-model"}]}' }
                        else { '{"id":"x","object":"chat.completion","model":"fake-model","choices":[{"index":0,"message":{"role":"assistant","content":"FAKE PLAIN TEXT"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3,"total_tokens":8}}' }
                $b = [System.Text.Encoding]::UTF8.GetBytes($body); $c.Response.ContentType = 'application/json'; $c.Response.OutputStream.Write($b, 0, $b.Length); $c.Response.Close()
            }
        }
        for ($i = 0; $i -lt 100; $i++) { try { $t = [System.Net.Sockets.TcpClient]::new('127.0.0.1', $script:Port); $t.Close(); break } catch { Start-Sleep -Milliseconds 100 } }
        $script:OldHost = $env:OLLAMA_HOST; $env:OLLAMA_HOST = "http://127.0.0.1:$($script:Port)"
        $script:FakeModel = InModuleScope AITriad { "ollama:$(Get-OllamaHostHash -BaseUrl (Get-OllamaBaseUrl)):fake-model" }
        $script:EDir = Join-Path ([System.IO.Path]::GetTempPath()) "vernacular-e2e-$(Get-Random)"
        New-Item -ItemType Directory -Path $script:EDir -Force | Out-Null; $script:EFile = Join-Path $script:EDir 'accelerationist.json'
        $script:EData = [PSCustomObject]@{ _schema_version = '3.0'; pov = 'test'; nodes = @(
            [PSCustomObject]@{ id = 'e-001'; description = 'A sufficiently long description of the first, human-edited node'; plain_description = 'Fixed by hand'; plain_description_version = 'old'; plain_description_provenance = 'human-edited' }
            [PSCustomObject]@{ id = 'e-002'; description = 'A sufficiently long description of the second, agent-corrected node'; plain_description = 'Fixed by an agent'; plain_description_version = 'old'; plain_description_provenance = 'agent-corrected' }
            [PSCustomObject]@{ id = 'e-003'; description = 'A sufficiently long description of the third, ai-generated node'; plain_description = 'Machine text'; plain_description_version = 'old'; plain_description_provenance = 'ai-generated' }
            [PSCustomObject]@{ id = 'e-004'; description = 'A sufficiently long description of the fourth node with no marker at all'; plain_description = 'Old text'; plain_description_version = 'old' }) }
    }
    BeforeEach { $script:EData | ConvertTo-Json -Depth 10 | Set-Content -Path $script:EFile -Encoding UTF8 }
    AfterAll {
        if ($script:Job) { Stop-Job $script:Job -ErrorAction SilentlyContinue; Remove-Job $script:Job -Force -ErrorAction SilentlyContinue }
        $env:OLLAMA_HOST = $script:OldHost
        if (Test-Path $script:EDir) { Remove-Item $script:EDir -Recurse -Force }
    }

    It '-Force overwrites the marked nodes: new text and version on disk, provenance flipped to ai-generated only on them, a WARN naming each node and its old marker, Written = the node count' {
        $res = InModuleScope AITriad -Parameters @{ Dir = $script:EDir; M = $script:FakeModel } {
            $out = @(Invoke-VernacularBatch -TaxonomyPath $Dir -Model $M -Version 'v2' -Force -Concurrency 1 -Confirm:$false 3>&1 6>&1)
            [pscustomobject]@{ R = @($out | Where-Object { $_.PSObject.Properties['Written'] })[0]; W = (@($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }) | ForEach-Object { $_.Message }) -join "`n" }
        }
        $res.R.Generated | Should -Be 4
        $res.R.Written | Should -Be 4
        $nodes = @((Get-Content -Raw $script:EFile | ConvertFrom-Json).nodes)
        foreach ($n in $nodes) { $n.plain_description | Should -Be 'FAKE PLAIN TEXT'; $n.plain_description_version | Should -Be 'v2' }
        ($nodes | Where-Object id -eq 'e-001').plain_description_provenance | Should -Be 'ai-generated'
        ($nodes | Where-Object id -eq 'e-002').plain_description_provenance | Should -Be 'ai-generated'
        ($nodes | Where-Object id -eq 'e-003').plain_description_provenance | Should -Be 'ai-generated'
        ($nodes | Where-Object id -eq 'e-004').PSObject.Properties['plain_description_provenance'] | Should -BeNullOrEmpty
        $res.W | Should -BeLike '*human-edited*e-001*'
        $res.W | Should -BeLike '*agent-corrected*e-002*'
        $res.W | Should -Not -BeLike '*e-003*'
        $res.W | Should -Not -BeLike '*e-004*'
    }
    It 'without -Force the marked nodes keep their text, version and marker; the others are regenerated; the Done line counts the skipped ones' {
        $res = InModuleScope AITriad -Parameters @{ Dir = $script:EDir; M = $script:FakeModel } {
            $out = @(Invoke-VernacularBatch -TaxonomyPath $Dir -Model $M -Version 'v2' -Concurrency 1 -Confirm:$false 3>&1 6>&1)
            [pscustomobject]@{ R = @($out | Where-Object { $_.PSObject.Properties['Written'] })[0]; Text = ($out | Where-Object { $_ -is [System.Management.Automation.InformationRecord] } | ForEach-Object { "$_" }) -join "`n"; W = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] -and $_.Message -like '*overwrote*' }).Count }
        }
        $res.R.Written | Should -Be 2
        $res.R.Skipped | Should -Be 2
        $res.Text | Should -BeLike '*Done. Generated: 2 | Skipped: 2 | Failed: 0 | Written: 2*'
        $nodes = @((Get-Content -Raw $script:EFile | ConvertFrom-Json).nodes)
        foreach ($id in 'e-001', 'e-002') { $n = $nodes | Where-Object id -eq $id; $n.plain_description_version | Should -Be 'old'; $n.plain_description | Should -Not -Be 'FAKE PLAIN TEXT' }
        ($nodes | Where-Object id -eq 'e-001').plain_description_provenance | Should -Be 'human-edited'
        ($nodes | Where-Object id -eq 'e-002').plain_description_provenance | Should -Be 'agent-corrected'
        foreach ($id in 'e-003', 'e-004') { ($nodes | Where-Object id -eq $id).plain_description | Should -Be 'FAKE PLAIN TEXT' }
        $res.W | Should -Be 0
    }
    It '-WhatIf returns the same Skipped total as the real run would (the hand-edited nodes included) and WouldGenerate for the rest' {
        $r = InModuleScope AITriad -Parameters @{ Dir = $script:EDir } { Invoke-VernacularBatch -TaxonomyPath $Dir -WhatIf 6>$null 3>$null }
        $r.Skipped | Should -Be 2
        $r.WouldGenerate | Should -Be 2
    }
}

Describe 'plain_description_provenance reaches the typed node (t/1897)' -Tag 'enrichment' {
    It 'ConvertTo-TaxonomyNode maps the field when present and leaves it empty when absent' {
        InModuleScope AITriad {
            $base = @{ id = 'acc-beliefs-001'; label = 'L'; description = 'd'; category = 'Beliefs'; parent_id = $null; children = @(); plain_description = 'p'; plain_description_version = 'v' }
            $with = ConvertTo-TaxonomyNode -PovKey 'accelerationist' -Node ([pscustomobject]($base + @{ plain_description_provenance = 'human-edited' }))
            $with.PlainDescriptionProvenance | Should -Be 'human-edited'
            $without = ConvertTo-TaxonomyNode -PovKey 'accelerationist' -Node ([pscustomobject]$base)
            $without.PlainDescriptionProvenance | Should -BeNullOrEmpty
        }
    }
}

Describe 'Invoke-VernacularBatch system prompt (t/1919)' -Tag 'enrichment' {
    It 'keeps rules 1 to 9 byte-for-byte (sha256 of the prompt before t/1919) and adds rule 10: describe the node only' {
        $p = InModuleScope AITriad { (Get-VernacularSystemPrompt) -replace "`r`n", "`n" }
        $lines = @($p -split "`n")
        $rule10 = @($lines | Where-Object { $_ -like '10. *' })
        $rule10.Count | Should -Be 1
        $rule10[0] | Should -BeLike '*Describe the node only*no example, intensifier*figure, date or time span*does not state*'
        $rule10[0] | Should -BeLike '*Do not strengthen the wording*"complete"*"totally"*"every single"*"very"*unless the description itself uses it*'   # t/1919 round 2: CL's blind read found 3 of 30 intensifiers
        $rule10[0] | Should -BeLike '*Every claim in your text must be in the description you were given.*'   # Quality t/1919 mutant pin: core of rule 10
        $rule10[0] | Should -BeLike '*say what is described in plain, neutral words.'
        $without = ($lines | Where-Object { $_ -notlike '10. *' }) -join "`n"
        $without = $without.TrimEnd("`n")
        ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($without))) -replace '-', '').ToLowerInvariant() |
            Should -Be '47f6153148c93c89138972c1837f05502344614a87e6a83d70bc69ba3fbffdf5'
        $lines[-1].TrimEnd() | Should -BeLike '10. *'
    }
    It 'Invoke-VernacularBatch uses that prompt and still defaults the version to flash-lite:v2 (the rule-10 prompt is v2: t/1919, TL ruling t/1919#9)' {
        $cmd = Get-Command Invoke-VernacularBatch -Module AITriad
        $cmd.ScriptBlock.ToString() | Should -Match '\$SystemPrompt = Get-VernacularSystemPrompt'
        $cmd.ScriptBlock.ToString() | Should -Match "\[string\]\`$Version = 'flash-lite:v2'"
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
