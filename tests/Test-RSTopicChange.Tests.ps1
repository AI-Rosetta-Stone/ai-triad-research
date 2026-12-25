# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Test-RSTopicChange and checked commits (t/3301)' -Tag 'topic','security' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psm1') -Force -WarningAction SilentlyContinue
        $script:FixturePack = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a'
        function Complete-FixtureSituations {
            param([string]$Pack)
            $manifest = Get-Content -Raw -LiteralPath (Join-Path $Pack 'topic.json') | ConvertFrom-Json
            $path = Join-Path $Pack 'taxonomy' 'data' 'situations.json'
            $situations = Get-Content -Raw -LiteralPath $path | ConvertFrom-Json
            foreach ($node in @($situations.nodes)) {
                $entries = [ordered]@{}
                foreach ($camp in @($manifest.camps)) {
                    $entries[[string]$camp.key] = [pscustomobject]@{ belief = 'A belief'; desire = 'A desire'; intention = 'An intention' }
                }
                $node.interpretations = [pscustomobject]$entries
            }
            $situations | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $path
        }
    }

    BeforeEach {
        $script:Pack = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null = New-RSTopicPack -Path $script:Pack -Name 'Tidal power'
        # CI has no git identity, and a pack commits nothing without one.
        & git -C $script:Pack config user.email 'fixture@example.com'
        & git -C $script:Pack config user.name 'Fixture'
        Copy-Item -LiteralPath (Join-Path $script:FixturePack 'topic.json') -Destination (Join-Path $script:Pack 'topic.json')
        $taxonomy = Join-Path $script:Pack 'taxonomy' 'data'
        New-Item -ItemType Directory -Path (Split-Path -Parent $taxonomy) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $script:FixturePack 'taxonomy' 'data') -Destination $taxonomy -Recurse
        Complete-FixtureSituations -Pack $script:Pack
    }

    It 'passes a valid pack without executing its hooks or scripts' {
        $marker = Join-Path $TestDrive 'pack-code-ran'
        $hook = Join-Path $script:Pack '.git' 'hooks' 'pre-commit'
        New-Item -ItemType Directory -Path (Split-Path -Parent $hook) -Force | Out-Null
        "Set-Content -LiteralPath '$marker' -Value planted" | Set-Content -LiteralPath $hook
        "Set-Content -LiteralPath '$marker' -Value planted" | Set-Content -LiteralPath (Join-Path $script:Pack 'setup' 'planted.ps1')
        $r = Test-RSTopicChange -Path $script:Pack
        $r.Passed | Should -BeTrue
        $r.Findings.Count | Should -Be 0
        Test-Path -LiteralPath $marker | Should -BeFalse
    }

    It 'reports pack-relative secret paths without quoting the secret, and honors the changed-file list' {
        $secret = 'sk-abcdefghijklmnopqrstuvwxyz'
        $secretFile = Join-Path $script:Pack 'setup' 'api.json'
        @{ api_key = $secret } | ConvertTo-Json | Set-Content -LiteralPath $secretFile
        $all = Test-RSTopicChange -Path $script:Pack
        $all.Passed | Should -BeFalse
        $all.Findings[0].Path | Should -Match '^setup/api\.json:\d+$'
        $all.Findings[0].Path | Should -Not -Match ([regex]::Escape($secret))
        $all.Findings[0].Message | Should -Not -Match ([regex]::Escape($secret))
        $other = Test-RSTopicChange -Path $script:Pack -Files @('README.md')
        $other.Passed | Should -BeTrue
    }

    It 'refuses malformed taxonomy and a situation missing the pack camp BDI fields' {
        $campPath = Join-Path $script:Pack 'taxonomy' 'data' 'builder.json'
        @{ nodes = @(@{ label = 'Missing id' }) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $campPath
        $badTaxonomy = Test-RSTopicChange -Path $script:Pack
        @($badTaxonomy.Findings | Where-Object Code -EQ 'taxonomy_invalid').Count | Should -BeGreaterThan 0
        $badTaxonomy.Findings[0].Path | Should -Not -Match ([regex]::Escape($script:Pack))

        $null = New-RSTopicPack -Path (Join-Path $TestDrive 'second-pack') -Name 'Second'
        $script:Pack = Join-Path $TestDrive 'second-pack'
        Copy-Item -LiteralPath (Join-Path $script:FixturePack 'topic.json') -Destination (Join-Path $script:Pack 'topic.json')
        New-Item -ItemType Directory -Path (Join-Path $script:Pack 'taxonomy') -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $script:FixturePack 'taxonomy' 'data') -Destination (Join-Path $script:Pack 'taxonomy' 'data') -Recurse
        Complete-FixtureSituations -Pack $script:Pack
        $situationPath = Join-Path $script:Pack 'taxonomy' 'data' 'situations.json'
        $situations = Get-Content -Raw -LiteralPath $situationPath | ConvertFrom-Json
        $situations.nodes[0].interpretations.PSObject.Properties.Remove('witness')
        $situations | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $situationPath
        $r = Test-RSTopicChange -Path $script:Pack
        @($r.Findings | Where-Object Code -EQ 'situation_bdi_incomplete').Count | Should -BeGreaterThan 0
        @($r.Findings | Where-Object Code -EQ 'situation_bdi_incomplete').Severity | Sort-Object -Unique | Should -Be 'warning'
    }

    It 'commits over an incomplete situation with a warning, and refuses a broken file it is asked to save (t/3301)' {
        $commit = { param($P, $File) Save-RSPackCommit -Path $P -Files @($File) -Message 'change' -WarningAction SilentlyContinue }
        'a note' | Set-Content -LiteralPath (Join-Path $script:Pack 'first.md')
        (& (Get-Module RosettaStone) $commit $script:Pack 'first.md').Commit | Should -Match '^[0-9a-f]{40}$'
        (& (Get-Module RosettaStone) $commit $script:Pack 'taxonomy/data/situations.json').Commit | Should -Match '^[0-9a-f]{40}$'
        Set-Content -LiteralPath (Join-Path $script:Pack 'taxonomy' 'data' 'situations.json') -Value '{ broken'
        { & (Get-Module RosettaStone) $commit $script:Pack 'taxonomy/data/situations.json' } | Should -Throw '*situations.json*'
    }

    It 'refuses a commit before staging secrets and lists only safe findings' {
        $secret = 'sk-abcdefghijklmnopqrstuvwxyz'
        @{ api_key = $secret } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $script:Pack 'setup' 'api.json')
        $e = try {
            & (Get-Module RosettaStone) { param($P) Save-RSPackCommit -Path $P -Files @('setup/api.json') -Message 'bad change' } $script:Pack
        } catch { $_ }
        $e | Should -Not -BeNullOrEmpty
        $e.Exception.Message | Should -Match 'setup/api.json'
        $e.Exception.Message | Should -Not -Match ([regex]::Escape($secret))
        $status = RosettaStone\Invoke-RSTopicGit -Path $script:Pack -Arguments @('status', '--porcelain', '--', 'setup/api.json')
        $status.Output | Should -Match '^\?\?'
    }

    It 'commits a good named change through the same checker' {
        'safe note' | Set-Content -LiteralPath (Join-Path $script:Pack 'notes.md')
        $r = & (Get-Module RosettaStone) { param($P) Save-RSPackCommit -Path $P -Files @('notes.md') -Message 'safe change' } $script:Pack
        $r.Commit | Should -Not -BeNullOrEmpty
        $head = RosettaStone\Invoke-RSTopicGit -Path $script:Pack -Arguments @('show', '--format=%s', '--no-patch', 'HEAD')
        $head.Output.Trim() | Should -Be 'safe change'
    }
}
