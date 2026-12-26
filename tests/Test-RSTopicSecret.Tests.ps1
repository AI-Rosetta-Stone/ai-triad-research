# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Test-RSTopicSecret (t/3205)' -Tag 'topic','security' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psm1') -Force -WarningAction SilentlyContinue
    }
    AfterAll {
        & (Get-Module RosettaStone) { $script:ActiveTopicContext = $null }
    }

    It 'passes a clean pack and ignores placeholders' {
        $root = Join-Path $TestDrive 'clean'
        New-Item -ItemType Directory -Path $root -Force | Out-Null
        @'
{"apiKey":"<GEMINI_API_KEY>","token":"${TOKEN}","password":"not-set","note":"no credential here"}
'@ | Set-Content -LiteralPath (Join-Path $root 'settings.json')
        'GEMINI_API_KEY=$env:GEMINI_API_KEY' | Set-Content -LiteralPath (Join-Path $root '.env')
        $r = Test-RSTopicSecret -Path $root
        $r.Passed | Should -BeTrue
        @($r.Findings).Count | Should -Be 0
    }

    It 'reports file and line for assignments, tokens and private keys without their values' {
        $root = Join-Path $TestDrive 'secrets'
        New-Item -ItemType Directory -Path $root -Force | Out-Null
        @'
{
  "GEMINI_API_KEY": "madeUpGeminiKey1234567890",
  "note": "ok"
}
'@ | Set-Content -LiteralPath (Join-Path $root 'config.json')
        'anthropic_api_key: madeUpAnthropicKey1234567890' | Set-Content -LiteralPath (Join-Path $root 'settings.yml')
        'ghp_abcdefghijklmnopqrstuvwxyz1234' | Set-Content -LiteralPath (Join-Path $root 'token.txt')
        @(
            'sk-ant-abcdefghijklmnopqrstuvwxyz',
            'sk-proj-1234567890abcdef',
            'gsk_abcdefghijklmnopqrstuvwxyz'
        ) | Add-Content -LiteralPath (Join-Path $root 'token.txt')
        'GROQ_API_KEY=madeUpGroqKey1234567890' | Set-Content -LiteralPath (Join-Path $root '.env.local')
        '-----BEGIN PRIVATE KEY-----' | Set-Content -LiteralPath (Join-Path $root 'key.pem')
        $r = Test-RSTopicSecret -Path $root
        $r.Passed | Should -BeFalse
        @($r.Findings).Count | Should -Be 8
        $r.Findings.Code | Should -Contain 'secret_assignment'
        $r.Findings.Code | Should -Contain 'secret_token'
        $r.Findings.Code | Should -Contain 'private_key'
        $r.Findings.Path | Should -Contain 'config.json:2'
        $r.Findings.Path | Should -Contain 'settings.yml:1'
        $r.Findings.Path | Should -Contain 'token.txt:1'
        $r.Findings.Path | Should -Contain 'key.pem:1'
        $r.Findings.Path | Should -Contain '.env.local:1'
        $json = $r | ConvertTo-Json -Depth 6
        $json | Should -Not -Match 'madeUpGeminiKey1234567890|madeUpAnthropicKey1234567890|ghp_abcdefghijklmnopqrstuvwxyz1234'
    }

    It 'reports every credential match on a line, not only the first submatch' {
        $root = Join-Path $TestDrive 'submatches'
        New-Item -ItemType Directory -Path $root -Force | Out-Null
        'ghp_abcdefghijklmnopqrstuvwxyz1234 gsk_abcdefghijklmnopqrstuvwxyz' | Set-Content -LiteralPath (Join-Path $root 'tokens.txt')
        $r = Test-RSTopicSecret -Path $root
        @($r.Findings | Where-Object Code -EQ 'secret_token').Count | Should -Be 2
        @($r.Findings.Path | Select-Object -Unique) | Should -Be @('tokens.txt:1')
    }

    It 'reports every token on a line with the built-in scanner too' {
        $found = @(& (Get-Module RosettaStone) { Test-TopicSecretText -RelativePath 'tokens.txt' -LineNumber 1 -Text 'ghp_abcdefghijklmnopqrstuvwxyz1234 gsk_abcdefghijklmnopqrstuvwxyz' })
        @($found | Where-Object Code -EQ 'secret_token').Count | Should -Be 2
    }

    It 'keeps the built-in fallback scanner equivalent when rg is unavailable' {
        $text = "api_key = 'sk-abcdefghijklmnopqrstuvwxyz'`n`nnot-a-secret = 'placeholder'"
        $findings = @(& (Get-Module RosettaStone) { param($T) Test-TopicSecretText -RelativePath 'fallback.json' -LineNumber 1 -Text $T } $text)
        $findings.Count | Should -Be 2
        $findings.Code | Should -Contain 'secret_assignment'
        $findings.Code | Should -Contain 'secret_token'
        $findings.Path | Should -Contain 'fallback.json:1'
    }

    It 'scans .key, .ppk and .asc files for private key blocks' {
        foreach ($extension in 'key', 'ppk', 'asc') {
            $root = Join-Path $TestDrive "key-$extension"
            New-Item -ItemType Directory -Path $root -Force | Out-Null
            '-----BEGIN PRIVATE KEY-----' | Set-Content -LiteralPath (Join-Path $root "private.$extension")
            $r = Test-RSTopicSecret -Path $root
            $r.Passed | Should -BeFalse
            @($r.Findings).Count | Should -Be 1
            $r.Findings[0].Path | Should -Be "private.$extension`:1"
            $r.Findings[0].Code | Should -Be 'private_key'
        }
    }

    It 'skips .git contents but scans a root dotenv file' {
        $root = Join-Path $TestDrive 'git-excluded'
        New-Item -ItemType Directory -Path (Join-Path $root '.git') -Force | Out-Null
        'api_key=madeUpGitKey1234567890' | Set-Content -LiteralPath (Join-Path $root '.git/config')
        'api_key=madeUpGitKey1234567890' | Set-Content -LiteralPath (Join-Path $root '.env')
        $r = Test-RSTopicSecret -Path $root
        @($r.Findings).Count | Should -Be 1
        $r.Findings[0].Path | Should -Be '.env:1'
    }

    It 'reads or reports every file that is not a known binary type, <Scanner> (t/3522)' -ForEach @(
        @{ Scanner = 'with rg'; NoRg = $false }
        @{ Scanner = 'without rg'; NoRg = $true }
    ) {
        if ($NoRg) { Mock -ModuleName RosettaStone Get-Command { } -ParameterFilter { $Name -eq 'rg' } }
        # Only unlisted types, so nothing here depends on a listed one being present.
        $root = Join-Path $TestDrive "unlisted-$NoRg"
        New-Item -ItemType Directory -Path (Join-Path $root 'node_modules') -Force | Out-Null
        $key = 'ghp_abcdefghijklmnopqrstuvwxyz1234'
        foreach ($name in 'writes.jsonl', 'run.log', 'notes.rst', 'node_modules/kept.js') {
            $key | Set-Content -LiteralPath (Join-Path $root $name)
        }
        $stream = [System.IO.File]::Create((Join-Path $root 'large.jsonl'))
        try { $stream.SetLength(100MB + 1) } finally { $stream.Dispose() }
        # Over 10 MB is read, not refused: saved debates are often that big.
        [System.IO.File]::WriteAllText((Join-Path $root 'debate.json'), (("a line of debate
" * 700000) + $key))
        $r = Test-RSTopicSecret -Path $root -WarningAction SilentlyContinue
        $r.Passed | Should -BeFalse
        @($r.Findings.Path | Sort-Object) | Should -Be @('debate.json:700001', 'large.jsonl', 'node_modules/kept.js:1', 'notes.rst:1', 'run.log:1', 'writes.jsonl:1')
        @($r.Findings | Where-Object Path -EQ 'large.jsonl').Code | Should -Be 'secret_scan_file_too_large'
    }

    It 'defaults to the session topic pack root' {
        $root = Join-Path $TestDrive 'session-pack'
        New-Item -ItemType Directory -Path $root -Force | Out-Null
        $manifest = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' 'builtin-ai-manifest.json') | ConvertFrom-Json -AsHashtable
        $ctx = New-RSTopicContext -Manifest $manifest -DataRoot $root -PackRoot $root
        Use-RSTopic -TopicContext $ctx
        $r = Test-RSTopicSecret
        $r.Passed | Should -BeTrue
        $r.Path | Should -Be $root
    }

    It 'refuses a missing pack directory with an ActionableError' {
        $missing = Join-Path $TestDrive 'missing'
        $e = try { Test-RSTopicSecret -Path $missing } catch { $_ }
        $e | Should -Not -BeNullOrEmpty
        $e.FullyQualifiedErrorId | Should -Be 'ActionableError'
        $e.Exception.Message | Should -Match 'Topic pack directory not found'
    }
}
