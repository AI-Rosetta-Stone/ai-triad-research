# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1259: deploy-azure.yml's preflight must refuse an empty ADMIN_USERS secret (a silent empty admin list),
# print counts only, and let a normal value through. The test extracts the real step script and runs it.

Describe 'deploy-azure.yml refuses an empty ADMIN_USERS (t/1259)' {
    BeforeAll {
        $wf = Get-Content (Join-Path $PSScriptRoot '..' '.github' 'workflows' 'deploy-azure.yml') -Raw
        $m = [regex]::Match($wf, '(?s)- name: Refuse to deploy with an empty ADMIN_USERS \(t/1259\)\r?\n.*?run: \|\r?\n(?<body>.*?)\r?\n\r?\n      - name:')
        $script:Body = ($m.Groups['body'].Value -split "\r?\n" | ForEach-Object { $_ -replace '^ {10}', '' }) -join "`n"
        $gitBash = 'C:\Program Files\Git\bin\bash.exe'
        $script:Bash = if (Test-Path $gitBash) { $gitBash } else { (Get-Command bash -ErrorAction SilentlyContinue).Source }  # not WSL's bash.exe on Windows
        function script:Invoke-Step([string]$Value) {
            $f = Join-Path ([IO.Path]::GetTempPath()) "t1259-$([guid]::NewGuid()).sh"
            [IO.File]::WriteAllText($f, $script:Body + "`n")
            try {
                $env:ADMIN_USERS_VALUE = $Value
                $usr = Join-Path (Split-Path (Split-Path $script:Bash)) 'usr' 'bin'
                if (Test-Path $usr) { $env:PATH = "$usr$([IO.Path]::PathSeparator)$env:PATH" }  # Git for Windows: tr/sed/grep
                $out = & $script:Bash $f 2>&1 | Out-String
                [pscustomobject]@{ Exit = $LASTEXITCODE; Out = $out }
            } finally { Remove-Item $f -Force; Remove-Item Env:\ADMIN_USERS_VALUE -ErrorAction SilentlyContinue }
        }
    }

    It 'the step exists in the preflight job, before the digest is resolved' {
        $script:Body | Should -Not -BeNullOrEmpty
        $wf = Get-Content (Join-Path $PSScriptRoot '..' '.github' 'workflows' 'deploy-azure.yml') -Raw
        $wf.IndexOf('Refuse to deploy with an empty ADMIN_USERS') | Should -BeLessThan $wf.IndexOf('Resolve image digest from per-SHA tag')
        $wf | Should -Match 'ADMIN_USERS_VALUE: \$\{\{ secrets\.ADMIN_USERS \}\}'
    }

    It 'refuses empty, whitespace-only and malformed values, and a valid entry next to a malformed one' -Skip:(-not (Get-Command bash -ErrorAction SilentlyContinue)) -ForEach @(
        @{ V = '' }, @{ V = '   ' }, @{ V = ',,' }, @{ V = 'nocolon' }, @{ V = 'github:' }, @{ V = 'github:1,garbage' }, @{ V = 'github:1, google:' }, @{ V = 'github:12345,githb12345' }
    ) {
        $r = Invoke-Step $V
        $r.Exit | Should -Be 1
        $r.Out | Should -Match '::error::'
    }

    It 'accepts one or two valid entries and prints only the count' -Skip:(-not (Get-Command bash -ErrorAction SilentlyContinue)) {
        $r1 = Invoke-Step 'github:12345'
        $r1.Exit | Should -Be 0
        $r1.Out | Should -Match 'has 1 valid entry'
        $r2 = Invoke-Step 'github:12345, google:67890'
        $r2.Exit | Should -Be 0
        $r2.Out | Should -Match 'has 2 valid entries'
        $r2.Out | Should -Not -Match '12345|67890'
        $r3 = Invoke-Step 'github:1,,google:2'
        $r3.Exit | Should -Be 0
        $r3.Out | Should -Match 'has 2 valid entries, 0 malformed'
        (Invoke-Step 'GitHub:123').Exit | Should -Be 0
    }
}
