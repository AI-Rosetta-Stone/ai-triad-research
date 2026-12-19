# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    t/2656: pre-push-checks.sh discovers an installed PowerShell 7 for the vitest parity
    process when `pwsh` is absent from PATH on Windows (Git Bash), and changes nothing else.

.DESCRIPTION
    The three TS/PS live-parity tests in lib/debate/findSituationBdiViolations.test.ts hard-throw
    when they cannot resolve `pwsh` (t/2643), so an environment gap blocks the push with an error
    that looks like a code defect. These tests run the REAL hook against a scratch repo and a stub
    pnpm whose vitest branch emulates that dependency (resolve `pwsh` from the inherited PATH and
    exec it; fail closed when absent), faulting each new decision site:
      - pwsh already on PATH              -> discovery does not run; existing resolution preserved;
      - missing + real PS7 (Windows)     -> discovery succeeds; the vitest child processes see a
                                             working pwsh and the push passes; APPENDING the
                                             install directory shadows nothing: a probe run with
                                             discovery off shows every other name (node, git, sh,
                                             pnpm, control) resolving exactly the same, and the
                                             only name whose resolvability changes is pwsh itself
                                             (createdump.exe is deliberately not asserted: it also
                                             lives in other PATH locations — Windows Performance
                                             Toolkit, Azure Functions Core Tools — so whether it
                                             changes is host-dependent, not a guarantee);
      - missing/broken PS7 at the trusted location (Windows, child environment cleared so the
                                             well-known ProgramFiles override actually reaches the
                                             hook — an inherited launch does not carry it) ->
                                             fail closed: the push stays blocked, with an
                                             actionable diagnostic naming the checked candidates;
      - a broken `pwsh` already on PATH   -> discovery does not run (existing resolution wins);
                                             the push fails exactly as it did before t/2656;
      - AITRIAD_PREPUSH_PWSH_DISCOVERY=off -> exactly the pre-t/2656 behavior;
      - a genuinely failing vitest        -> still blocks, even when discovery succeeded.
    There is deliberately NO environment seam that can introduce a candidate root: the only
    candidate is $PROGRAMFILES\PowerShell\7\pwsh.exe, the standard install root, which only an
    elevated process or the installer can write to (Lead, t/2656#3: trust comes from the
    location, before the candidate is executed; an env-set root would let an untrusted executable
    become a candidate, and verification executes candidates).
    Non-Windows behavior is unchanged by construction (the discovery gate is an $OSTYPE match, so
    linux/darwin/WSL runners never discover); the off-arm test proves the skip path on any
    platform, and the existing PrePush* suites running on the ubuntu CI exercise the gate's other
    arm. The vitest lock is untouched (the PATH append is scoped to the vitest step's subshell).
#>

Describe 'pre-push-checks.sh pwsh discovery for the vitest parity process (t/2656)' -Tag 'devops' {

    BeforeAll {
        function Get-AppPath([string]$Name) {
            Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path
        }
        $script:Sh = Get-AppPath 'sh'
        if (-not $script:Sh -and (Test-Path 'C:\Program Files\Git\bin\sh.exe')) { $script:Sh = 'C:\Program Files\Git\bin\sh.exe' }
        if (-not $script:Sh) { Write-Warning 'PrePushPwshDiscovery: no POSIX sh found; every test in this suite will be skipped.' }
        $script:Src = (Resolve-Path (Join-Path $PSScriptRoot '..')).ProviderPath
        $script:Sep = [IO.Path]::PathSeparator
        $script:Temps = [System.Collections.Generic.List[string]]::new()
        function New-TempDir([string]$Prefix) {
            $d = Join-Path ([IO.Path]::GetTempPath()) "$Prefix-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
            New-Item -ItemType Directory -Path $d | Out-Null
            $script:Temps.Add($d)
            $d
        }

        # Stub pnpm: eslint/tsc succeed at once; the vitest branch emulates the parity tests'
        # pwsh dependency — resolve `pwsh` from the inherited PATH and exec it, failing closed
        # when absent — unless AITRIAD_TEST_VITEST_RC forces a verdict. With
        # AITRIAD_TEST_PROBE_FILE set it also records, from inside the vitest child environment,
        # whether each probe name resolves (the shadowing proof: only `pwsh` may change).
        $script:StubDir = New-TempDir 't2656-stub'
        [IO.File]::WriteAllText((Join-Path $script:StubDir 'pnpm'), @'
#!/bin/sh
case " $* " in
  *" vitest "*)
    if [ -n "$AITRIAD_TEST_PROBE_FILE" ]; then
      for _stub_n in node git sh pnpm pwsh createdump t2656-control-name; do
        if command -v "$_stub_n" >/dev/null 2>&1; then
          echo "$_stub_n=resolvable" >>"$AITRIAD_TEST_PROBE_FILE"
        else
          echo "$_stub_n=absent" >>"$AITRIAD_TEST_PROBE_FILE"
        fi
      done
    fi
    _stub_rc="${AITRIAD_TEST_VITEST_RC:-}"
    if [ -z "$_stub_rc" ]; then
      if command -v pwsh >/dev/null 2>&1; then
        pwsh -NoProfile -NonInteractive -Command 'exit 0' >/dev/null 2>&1
        _stub_rc=$?
        echo "pwsh-probe rc=$_stub_rc" >>"$AITRIAD_TEST_LOG"
      else
        _stub_rc=1
        echo "pwsh-missing" >>"$AITRIAD_TEST_LOG"
      fi
    fi
    exit "$_stub_rc" ;;
esac
exit 0
'@.Replace("`r`n", "`n"))
        if (-not $IsWindows) { chmod +x (Join-Path $script:StubDir 'pnpm') }

        # PATH with every directory holding the named command removed. If that would also remove
        # git (both in one directory, as pwsh and git are in /usr/bin on Linux), the test can't
        # isolate the condition, so it is skipped rather than failing on "cannot find repo root".
        function Get-PathWithout([string]$Command) {
            $kept = @($env:PATH -split [regex]::Escape($script:Sep) | Where-Object {
                $_ -and -not (Get-ChildItem -LiteralPath $_ -Filter "$Command*" -File -ErrorAction SilentlyContinue |
                    Where-Object { $_.BaseName -eq $Command })
            })
            $hasGit = $kept | Where-Object {
                Get-ChildItem -LiteralPath $_ -Filter 'git*' -File -ErrorAction SilentlyContinue | Where-Object { $_.BaseName -eq 'git' }
            }
            if (-not $hasGit) { Set-ItResult -Skipped -Because "removing $Command from PATH would also remove git" }
            $kept -join $script:Sep
        }

        # A scratch repo whose last commit changes one taxonomy-editor TS file, so the plan has a
        # vitest-related step. node_modules exists so the precondition passes.
        function New-ScratchRepo {
            $r = New-TempDir 't2656-repo'
            & git -C $r init -q -b main
            & git -C $r config core.autocrlf false
            $dest = Join-Path $r 'operations/devops/pre-push-checks.sh'
            New-Item -ItemType Directory -Path (Split-Path $dest) -Force | Out-Null
            Copy-Item (Join-Path $script:Src 'operations/devops/pre-push-checks.sh') $dest
            Set-Content -Path (Join-Path $r 'README.md') -Value 'scratch'
            & git -C $r add -A
            & git -C $r -c user.email=t@example.invalid -c user.name=t commit -q -m base
            $f = Join-Path $r 'taxonomy-editor/src/a.ts'
            New-Item -ItemType Directory -Path (Split-Path $f) -Force | Out-Null
            [IO.File]::WriteAllText($f, "export const a = 1;`n")
            & git -C $r add -- taxonomy-editor/src/a.ts
            & git -C $r -c user.email=t@example.invalid -c user.name=t commit -q -m change
            New-Item -ItemType Directory -Path (Join-Path $r 'taxonomy-editor/node_modules') | Out-Null
            $r
        }

        function Invoke-Checks([string]$Repo, [string]$Path, [hashtable]$ExtraEnv = @{}) {
            $base = (& git -C $Repo rev-parse HEAD~1).Trim(); $head = (& git -C $Repo rev-parse HEAD).Trim()
            $oldPath = $env:PATH
            $saved = @{}
            Push-Location $Repo
            try {
                $env:PATH = "$($script:StubDir)$script:Sep$Path"
                foreach ($k in $ExtraEnv.Keys) {
                    $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
                    [Environment]::SetEnvironmentVariable($k, [string]$ExtraEnv[$k], 'Process')
                }
                $out = & $script:Sh (Join-Path $Repo 'operations/devops/pre-push-checks.sh') $base $head 2>&1
                $code = $LASTEXITCODE
            } finally {
                $env:PATH = $oldPath
                foreach ($k in $ExtraEnv.Keys) {
                    if ($null -eq $saved[$k]) { Remove-Item "Env:\$k" -ErrorAction SilentlyContinue }
                    else { Set-Item "Env:\$k" $saved[$k] }
                }
                Pop-Location
            }
            [pscustomobject]@{ Code = $code; Out = ($out -join "`n") }
        }

        # Launch the hook with a CLEARED child environment: the only way observed to make the
        # well-known ProgramFiles variable differ for the hook process (an inherited launch does
        # not carry an override of a well-known variable — empirical: parent sees the override,
        # the sh/cmd children see the system value; a cleared environment + explicit set does
        # reach them). Used to construct the fail-closed arms against a fake trusted location.
        function Invoke-ChecksIsolatedEnv([string]$Repo, [string]$Path, [hashtable]$ExtraEnv = @{}) {
            $base = (& git -C $Repo rev-parse HEAD~1).Trim(); $head = (& git -C $Repo rev-parse HEAD).Trim()
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = $script:Sh
            $psi.Arguments = "`"$((Join-Path $Repo 'operations/devops/pre-push-checks.sh') -replace '\\', '/')`" `"$base`" `"$head`""
            $psi.UseShellExecute = $false
            $psi.RedirectStandardOutput = $true
            $psi.RedirectStandardError = $true
            $psi.WorkingDirectory = $Repo
            $psi.EnvironmentVariables.Clear()
            $psi.EnvironmentVariables['PATH'] = "$($script:StubDir)$script:Sep$Path"
            $psi.EnvironmentVariables['SystemRoot'] = $env:SystemRoot
            $psi.EnvironmentVariables['ComSpec'] = if ($env:ComSpec) { $env:ComSpec } else { 'C:\Windows\system32\cmd.exe' }
            $psi.EnvironmentVariables['ProgramFiles'] = if ($env:ProgramFiles) { $env:ProgramFiles } else { 'C:\Program Files' }
            $scratch = New-TempDir 't2656-isolated'
            $psi.EnvironmentVariables['LOCALAPPDATA'] = $scratch
            $psi.EnvironmentVariables['TEMP'] = $scratch
            $psi.EnvironmentVariables['TMP'] = $scratch
            $psi.EnvironmentVariables['TMPDIR'] = $scratch
            $psi.EnvironmentVariables['HOME'] = $scratch
            $psi.EnvironmentVariables['USERPROFILE'] = $scratch
            foreach ($k in $ExtraEnv.Keys) { $psi.EnvironmentVariables[$k] = [string]$ExtraEnv[$k] }
            $p = [System.Diagnostics.Process]::Start($psi)
            $so = $p.StandardOutput.ReadToEndAsync(); $se = $p.StandardError.ReadToEndAsync()
            $p.WaitForExit()
            [pscustomobject]@{ Code = $p.ExitCode; Out = (@($so.Result) + @($se.Result)) -join "`n" }
        }
    }

    AfterAll {
        foreach ($r in @($script:Temps)) { if ($r) { Remove-Item -LiteralPath $r -Recurse -Force -ErrorAction SilentlyContinue } }
        if ($script:StubDir) { Remove-Item -LiteralPath $script:StubDir -Recurse -Force -ErrorAction SilentlyContinue }
    }
    BeforeEach {
        if (-not $script:Sh) { Set-ItResult -Skipped -Because 'no POSIX sh available' }
    }

    It 'preserves existing resolution: pwsh already on PATH, discovery does not run' {
        if (-not (Get-Command pwsh -ErrorAction SilentlyContinue)) { Set-ItResult -Skipped -Because 'pwsh is not on PATH on this runner' }
        $r = New-ScratchRepo
        $res = Invoke-Checks $r $env:PATH
        $res.Code | Should -Be 0
        $res.Out | Should -Not -Match 't/2656'
    }

    It 'Windows: missing PATH with a real installed pwsh succeeds, appends the install directory, and shadows nothing' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        if (-not (Get-Command pwsh -ErrorAction SilentlyContinue)) { Set-ItResult -Skipped -Because 'no installed pwsh to discover' }
        $r = New-ScratchRepo
        $log = Join-Path ([IO.Path]::GetTempPath()) "t2656-log-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($log)
        $probeOn = Join-Path ([IO.Path]::GetTempPath()) "t2656-probe-on-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($probeOn)
        # Hermetic: keep the vitest pass marker out of the real marker dir, and give EACH run its
        # own empty marker dir — a shared one would let the on-run's marker turn the off-run into
        # a 0-test delta run that passes for the wrong reason.
        $markerDirOn = New-TempDir 't2656-marker-on'
        $markerDirOff = New-TempDir 't2656-marker-off'
        $res = Invoke-Checks $r (Get-PathWithout 'pwsh') @{ AITRIAD_TEST_LOG = $log; AITRIAD_TEST_PROBE_FILE = $probeOn; AITRIAD_PREPUSH_MARKER_DIR = $markerDirOn }
        $res.Code | Should -Be 0
        $res.Out | Should -Match 't/2656: pwsh is not on PATH; discovered PowerShell 7 at'
        $res.Out | Should -Match 'PowerShell/7/pwsh\.exe'
        (Get-Content $log) -contains 'pwsh-probe rc=0' | Should -BeTrue
        # Appending shadows nothing: with discovery off, every probe name resolves exactly the
        # same as with discovery on, except the two names the exposed install directory adds
        # (pwsh, createdump — both real Microsoft tools; nothing existing is shadowed or reordered).
        $probeOff = Join-Path ([IO.Path]::GetTempPath()) "t2656-probe-off-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($probeOff)
        $resOff = Invoke-Checks $r (Get-PathWithout 'pwsh') @{
            AITRIAD_TEST_LOG               = $log
            AITRIAD_TEST_PROBE_FILE        = $probeOff
            AITRIAD_PREPUSH_PWSH_DISCOVERY = 'off'
            AITRIAD_PREPUSH_MARKER_DIR     = $markerDirOff
        }
        $resOff.Code | Should -Be 1   # pwsh genuinely missing: the pre-t/2656 failure, kept
        $on = @(Get-Content $probeOn); $off = @(Get-Content $probeOff)
        # The only name whose resolvability changes is pwsh. Appending never reorders or shadows
        # an existing resolution, so node/git/sh/pnpm resolve the same either way, and the control
        # name is absent either way. createdump is deliberately not asserted (host-dependent: it
        # also lives in other PATH locations on some hosts). NOTE: assign-then-count, never an
        # inline `@($diff = Compare-Object …)` — an assignment statement emits nothing to the
        # pipeline, so the @() capture would be empty and the count would read 0.
        $diff = @(Compare-Object $on $off | Where-Object { $_.InputObject -like 'pwsh=*' })
        $diff.Count | Should -Be 2
        @($on) -contains 'pwsh=resolvable' | Should -BeTrue
        @($off) -contains 'pwsh=absent' | Should -BeTrue
        foreach ($n in @('node', 'git', 'sh', 'pnpm')) {
            @($on) -contains "$n=resolvable" | Should -BeTrue
            @($off) -contains "$n=resolvable" | Should -BeTrue
        }
        @($on) -contains 't2656-control-name=absent' | Should -BeTrue
        @($off) -contains 't2656-control-name=absent' | Should -BeTrue
    }

    It 'Windows: a broken pwsh at the trusted location fails closed with an actionable diagnostic and the push stays blocked' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $r = New-ScratchRepo
        # The child environment is cleared so the ProgramFiles override reaches the hook: the
        # trusted location is a fake root holding an unverifiable pwsh.exe.
        $broken = New-TempDir 't2656-broken'
        $psDir = Join-Path $broken 'PowerShell/7'
        New-Item -ItemType Directory -Path $psDir | Out-Null
        [IO.File]::WriteAllText((Join-Path $psDir 'pwsh.exe'), "not-a-executable`n")
        $log = Join-Path ([IO.Path]::GetTempPath()) "t2656-log-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($log)
        $res = Invoke-ChecksIsolatedEnv $r (Get-PathWithout 'pwsh') @{
            ProgramFiles       = $broken
            AITRIAD_TEST_LOG  = $log
        }
        $res.Code | Should -Be 1
        $res.Out | Should -Match 'WARN t/2656: pwsh is not on PATH and no verified PowerShell 7 installation was found'
        $res.Out | Should -Match 'present, failed verification'
        $res.Out | Should -Match 'winget install Microsoft\.PowerShell'
        (Get-Content $log) -contains 'pwsh-missing' | Should -BeTrue
    }

    It 'Windows: a genuinely absent pwsh at the trusted location fails closed the same way' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $r = New-ScratchRepo
        $empty = New-TempDir 't2656-emptyroot'
        $log = Join-Path ([IO.Path]::GetTempPath()) "t2656-log-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($log)
        $res = Invoke-ChecksIsolatedEnv $r (Get-PathWithout 'pwsh') @{
            ProgramFiles       = $empty
            AITRIAD_TEST_LOG  = $log
        }
        $res.Code | Should -Be 1
        $res.Out | Should -Match 'WARN t/2656: pwsh is not on PATH and no verified PowerShell 7 installation was found'
        $res.Out | Should -Match 'not present'
        $res.Out | Should -Match 'winget install Microsoft\.PowerShell'
        (Get-Content $log) -contains 'pwsh-missing' | Should -BeTrue
    }

    It 'a broken pwsh already on PATH is not masked: discovery does not run and the push fails exactly as before t/2656' {
        $r = New-ScratchRepo
        # A `pwsh` that resolves but cannot run. Discovery must keep its hands off: the existing
        # (broken) resolution is preserved and the failure is the pre-t/2656 one.
        $brokenDir = New-TempDir 't2656-brokenpwsh'
        [IO.File]::WriteAllText((Join-Path $brokenDir 'pwsh'), "#!/bin/sh`nexit 1`n")
        if (-not $IsWindows) { chmod +x (Join-Path $brokenDir 'pwsh') }
        $log = Join-Path ([IO.Path]::GetTempPath()) "t2656-log-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($log)
        $res = Invoke-Checks $r "$($brokenDir)$($script:Sep)$($env:PATH)" @{ AITRIAD_TEST_LOG = $log }
        $res.Code | Should -Be 1
        $res.Out | Should -Not -Match 't/2656'
        (Get-Content $log) -contains 'pwsh-probe rc=1' | Should -BeTrue
    }

    It 'AITRIAD_PREPUSH_PWSH_DISCOVERY=off disables discovery: exactly the pre-t/2656 behavior' {
        $r = New-ScratchRepo
        $log = Join-Path ([IO.Path]::GetTempPath()) "t2656-log-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($log)
        $res = Invoke-Checks $r (Get-PathWithout 'pwsh') @{
            AITRIAD_PREPUSH_PWSH_DISCOVERY = 'off'
            AITRIAD_TEST_LOG               = $log
        }
        $res.Code | Should -Be 1
        $res.Out | Should -Not -Match 't/2656'
        (Get-Content $log) -contains 'pwsh-missing' | Should -BeTrue
    }

    It 'a genuinely failing vitest still blocks even when discovery succeeded' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        if (-not (Get-Command pwsh -ErrorAction SilentlyContinue)) { Set-ItResult -Skipped -Because 'no installed pwsh to discover' }
        $r = New-ScratchRepo
        $res = Invoke-Checks $r (Get-PathWithout 'pwsh') @{ AITRIAD_TEST_VITEST_RC = '1' }
        $res.Code | Should -Be 1
        $res.Out | Should -Match 't/2656: pwsh is not on PATH; discovered PowerShell 7 at'
        $res.Out | Should -Match 'BLOCKED'
    }
}
