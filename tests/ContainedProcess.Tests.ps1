# t/3124: the helper the scheduled wrappers start git and node with. The containment and quiet-gap cases need Windows.
BeforeAll {
    . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'ContainedProcess.ps1')
    $script:Pwsh = (Get-Process -Id $PID).Path
    function Invoke-Script([string]$Code, [double]$Limit = 60) {
        $file = Join-Path $TestDrive ('c{0}.ps1' -f [guid]::NewGuid().ToString('N'))
        Set-Content -LiteralPath $file -Value $Code
        Invoke-ContainedProcess -File $script:Pwsh -ArgumentList @('-NoProfile', '-NonInteractive', '-File', $file) -TimeoutSeconds $Limit
    }
}

Describe 'Invoke-ContainedProcess' {
    It 'returns stdout then stderr and the exit code' {
        $r = Invoke-Script '[Console]::Error.WriteLine("bad"); [Console]::Out.WriteLine("good"); exit 7'
        $r.ExitCode | Should -Be 7
        $r.TimedOut | Should -BeFalse
        @($r.Text -split "`r?`n" | Where-Object { $_ }) | Should -Be @('good', 'bad')
    }

    It 'passes every argument through unchanged' {
        $file = Join-Path $TestDrive 'args.ps1'
        Set-Content -LiteralPath $file -Value 'ConvertTo-Json -Compress -InputObject @($args)'
        $sent = @('plain', 'with space', 'say "hi"', 'ends\', 'two\\ slashes "\', '', 'a&b|c>d', '%PATH%')
        $r = Invoke-ContainedProcess -File $script:Pwsh -ArgumentList (@('-NoProfile', '-File', $file) + $sent) -TimeoutSeconds 60
        @($r.Text | ConvertFrom-Json) | Should -Be $sent
    }

    It 'runs in the given directory' {
        $r = Invoke-ContainedProcess -File $script:Pwsh -ArgumentList @('-NoProfile', '-Command', '(Get-Location).ProviderPath') -TimeoutSeconds 60 -WorkingDirectory $TestDrive
        (Split-Path -Leaf $r.Text.Trim()) | Should -Be (Split-Path -Leaf (Resolve-Path $TestDrive).ProviderPath)
    }

    It 'gives the child end-of-file on stdin' {
        $r = Invoke-Script 'if ($null -eq [Console]::In.ReadLine()) { "eof" } else { "line" }' 30
        $r.TimedOut | Should -BeFalse
        $r.Text.Trim() | Should -Be 'eof'
    }

    It 'stops a child at the limit with exit code 124 and keeps what it had printed' {
        $r = Invoke-Script '"first"; Start-Sleep -Seconds 60' 8
        $r.TimedOut | Should -BeTrue
        $r.ExitCode | Should -Be 124
        $r.Text | Should -Match 'first'
    }

    It 'kills a process the child left behind, also after a normal exit' -Skip:(-not $IsWindows) {
        $r = Invoke-Script ('(Start-Process -FilePath ''{0}'' -ArgumentList ''-NoProfile'',''-Command'',''Start-Sleep 120'' -PassThru).Id' -f $script:Pwsh)
        $left = [int]$r.Text.Trim()
        $r.ExitCode | Should -Be 0
        Start-Sleep -Milliseconds 500
        Get-Process -Id $left -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
    }

    It 'reports the longest silent gap, not the total run time' -Skip:(-not $IsWindows) {
        $r = Invoke-Script '1..3 | ForEach-Object { "a$_"; Start-Sleep -Seconds 1 }; Start-Sleep -Seconds 4; "b"'
        $r.Quiet | Should -Match 'had output'
        $longest = [double]([regex]::Match($r.Quiet, 'longest quiet ([\d.]+) s').Groups[1].Value)
        $awake = [double]([regex]::Match($r.Quiet, 'awake ([\d.]+) s').Groups[1].Value)
        $longest | Should -BeGreaterThan 3.5
        $longest | Should -BeLessThan $awake
    }

    It 'keeps 16 MB of a stream, drops the rest and says so' -Skip:(-not $IsWindows) {
        $r = Invoke-Script '$chunk = "x" * 1MB; 1..17 | ForEach-Object { [Console]::Out.Write($chunk) }; [Console]::Error.Write("tail")'
        $r.ExitCode | Should -Be 0
        $r.Text.Length | Should -Be (16MB + 4)
        $r.Text.EndsWith('tail') | Should -BeTrue
        $r.Quiet | Should -Match 'WARN: output over 16 MB was dropped'
    }

    It 'says when a child printed nothing' -Skip:(-not $IsWindows) {
        (Invoke-Script 'exit 0').Quiet | Should -Match 'no output'
    }

    It 'throws, and starts nothing, when the program cannot be started' -Skip:(-not $IsWindows) {
        { Invoke-ContainedProcess -File (Join-Path $TestDrive 'missing.exe') -TimeoutSeconds 5 } | Should -Throw '*inside its job failed*'
    }
}
