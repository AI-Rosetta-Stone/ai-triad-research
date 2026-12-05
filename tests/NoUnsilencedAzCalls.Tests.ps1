# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1274: a bare `az containerapp update|revision ...|deployment group create` prints the whole resource JSON
# (systemData.createdBy is a personal email, env values) into the log of a PUBLIC repo's Actions run. Every such call
# in the deploy workflows and the scripts they run must say -o none (-o none or -o tsv, or be piped or assigned to a variable).

Describe 'deploy workflows and scripts do not print az resource JSON (t/1274)' {
    BeforeDiscovery {
        $root = Join-Path $PSScriptRoot '..'
        $script:Files = @(
            Get-ChildItem (Join-Path $root '.github/workflows') -Filter '*.yml'
            Get-ChildItem (Join-Path $root 'operations/devops') -Filter '*.ps1' -Recurse
            Get-ChildItem (Join-Path $root 'deploy/azure') -Filter '*.ps1'
        ) | ForEach-Object { @{ Path = $_.FullName; Name = $_.Name } }
    }

    BeforeAll {
        function Get-UnsilencedAz([string]$Path) {
            $lines = @(Get-Content -LiteralPath $Path)
            $start = '^\s*(&\s*)?az\s+(containerapp|deployment|role|resource|storage|keyvault|group|ad|monitor|acr|identity|webapp)\b'
            $bad = [System.Collections.Generic.List[string]]::new()
            $inHelp = $false
            for ($i = 0; $i -lt $lines.Count; $i++) {
                if ($lines[$i] -match '<#') { $inHelp = $true }
                if ($lines[$i] -match '#>') { $inHelp = $false; continue }
                if ($inHelp) { continue }
                if ($lines[$i] -notmatch $start) { continue }
                $cmd = $lines[$i]; $j = $i
                while (($cmd.TrimEnd().EndsWith('`') -or $cmd.TrimEnd().EndsWith('\')) -and $j + 1 -lt $lines.Count) { $j++; $cmd += ' ' + $lines[$j] }
                $quiet = $cmd -match '(\s-o|\s--output)\s*(none|tsv)(\s|$)' -or $cmd -match '\s--query\s'
                $piped = $cmd -match '\|' -or $cmd -match '\s>\s*\S'
                if (-not $quiet -and -not $piped) { $bad.Add("line $($i + 1): $($cmd.Trim())") }
                $i = $j
            }
            , $bad
        }
    }

    It '<Name> has no unsilenced az resource call' -ForEach $script:Files {
        $bad = Get-UnsilencedAz $Path
        ($bad -join "`n") | Should -BeNullOrEmpty
    }

    It 'catches a bare az containerapp update (the check has teeth)' {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) "t1274-$([guid]::NewGuid()).ps1"
        Set-Content $tmp 'az containerapp update --name x -g y --set-env-vars A=b'
        try { (Get-UnsilencedAz $tmp).Count | Should -Be 1 } finally { Remove-Item $tmp -Force }
    }

    It 'accepts -o none, a continuation line with -o none, and a captured call' {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) "t1274-$([guid]::NewGuid()).ps1"
        Set-Content $tmp @('az containerapp update --name x -o none', 'az containerapp revision activate `', '  --name x -o none', 'az containerapp show --name x --query a | ConvertFrom-Json')
        try { (Get-UnsilencedAz $tmp).Count | Should -Be 0 } finally { Remove-Item $tmp -Force }
    }
}
