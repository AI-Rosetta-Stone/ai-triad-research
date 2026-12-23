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
    exec it; fail closed when absent), faulting every new decision site:
      - pwsh already on PATH              -> discovery does not run; existing resolution preserved;
      - missing + real PS7 (Windows)     -> discovery succeeds via the REGISTRY trust anchor
                                             (HKLM ProgramFilesDir, read with reg.exe — never the
                                             overridable $PROGRAMFILES env var); the vitest child
                                             processes see a working pwsh and the push passes;
                                             APPENDING the install directory shadows nothing: probe
                                             runs with discovery on vs off record the ACTUAL resolved
                                             path of every probe name, and node/git/sh/pnpm resolve
                                             identically either way — the only names whose resolution
                                             changes are pwsh (always) and at most createdump (host-
                                             dependent: it also lives in other PATH locations —
                                             Windows Performance Toolkit, Azure Functions Core Tools);
      - untrusted ProgramFiles override  -> a valid-looking candidate under a caller-supplied
                                             ProgramFiles is NEVER executed (the env var is not a
                                             trust anchor); the success route names the registry root;
      - trusted root cannot be established (no reg.exe on PATH) -> fail closed, push stays blocked;
      - registry value points at a root with no PS7 -> fail closed ('not present');
      - hanging candidate -> the probe is BOUNDED (coreutils timeout), fails closed, and the run
                                             completes instead of holding the vitest lock forever;
      - coreutils timeout absent / failing -> discovery fails closed (an unbounded probe could hold
                                             the vitest lock, so discovery stops rather than risk it);
      - invalid AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT -> WARN + fallback to the default;
      - a broken `pwsh` already on PATH   -> discovery does not run (existing resolution wins);
                                             the push fails exactly as it did before t/2656;
      - AITRIAD_PREPUSH_PWSH_DISCOVERY=off -> exactly the pre-t/2656 behavior;
      - a genuinely failing vitest        -> still blocks, even when discovery succeeded;
      - delta route: a second changed file narrows the retry to the delta, and discovery still
                                             succeeds (the full/delta routes are both demonstrated).
    Every discovery diagnostic is scoped to the route it belongs to (Lead, t/2656#5): the timeout
    check, the knob WARN and the fail-closed WARN all live INSIDE discover_pwsh_for_vitest, after
    the mode/pwsh/OSTYPE gates, so none of them fires when discovery is off, pwsh is present, the
    route is non-Windows, or no vitest step ran.
    Trust boundary (Lead, t/2656#5): the trusted Program Files root comes from the HKLM registry
    (ProgramFilesDir), read with reg.exe — NOT from the $PROGRAMFILES environment variable: the env
    var is process-overridable (the override arm below proves a caller-supplied value is ignored),
    while HKLM is machine-wide and writable only by an elevated process. The ACL assumption is
    verified empirically (a non-elevated write into C:\Program Files\PowerShell\7 is denied; Users
    hold ReadAndExecute only), so an unprivileged caller cannot plant a reparse point or an
    untrusted executable inside the trusted root. There is deliberately NO environment seam that
    can introduce a candidate root.
    Non-Windows behavior is unchanged by construction (the discovery gate is an $OSTYPE match, so
    linux/darwin/WSL runners never discover); the off-arm test proves the skip path on any platform,
    and the existing PrePush* suites running on the ubuntu CI exercise the gate's other arm.
    The vitest lock is untouched (the PATH append is scoped to the vitest step's subshell).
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
        # the ACTUAL resolved path of each probe name (command -v output), or `absent` — the
        # shadowing proof compares resolved paths, not mere resolvability (Lead, t/2656#5).
        $script:StubDir = New-TempDir 't2656-stub'
        [IO.File]::WriteAllText((Join-Path $script:StubDir 'pnpm'), @'
#!/bin/sh
case " $* " in
  *" vitest "*)
    if [ -n "$AITRIAD_TEST_PROBE_FILE" ]; then
      for _stub_n in node git sh pnpm pwsh createdump t2656-control-name; do
        if _stub_p=$(command -v "$_stub_n" 2>/dev/null); then
          echo "$_stub_n=$_stub_p" >>"$AITRIAD_TEST_PROBE_FILE"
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

        # PATH with every directory holding one of the named commands removed. If that would also
        # remove git (a directory can hold both pwsh and git), the test can't isolate the
        # condition, so it is skipped rather than failing on "cannot find repo root".
        function Get-PathWithoutCommands([string[]]$Names) {
            $kept = [System.Collections.Generic.List[string]]::new()
            foreach ($dir in ($env:PATH -split [regex]::Escape($script:Sep))) {
                if (-not $dir) { continue }
                $hit = $false
                foreach ($n in $Names) {
                    $f = Get-ChildItem -LiteralPath $dir -Filter "$n*" -File -ErrorAction SilentlyContinue |
                        Where-Object { $_.BaseName -eq $n } | Select-Object -First 1
                    if ($f) { $hit = $true; break }
                }
                if (-not $hit) { $kept.Add($dir) }
            }
            $hasGit = $false
            foreach ($dir in $kept) {
                if (Get-ChildItem -LiteralPath $dir -Filter 'git*' -File -ErrorAction SilentlyContinue |
                        Where-Object { $_.BaseName -eq 'git' } | Select-Object -First 1) { $hasGit = $true; break }
            }
            if (-not $hasGit) { Set-ItResult -Skipped -Because "removing $($Names -join ', ') from PATH would also remove git" }
            $kept -join $script:Sep
        }
        function Get-PathWithout([string]$Command) { Get-PathWithoutCommands @($Command) }

        # A minimal command environment: every file of Git's /usr/bin EXCEPT the coreutils
        # `timeout`. Used to prove discovery fails closed when `timeout` is absent (Lead,
        # t/2656#5): sh's command lookup ignores the exec bit on NTFS, so a fake `timeout`
        # cannot shadow the real one — the name must be absent from PATH instead. The msys
        # runtime DLLs live in /usr/bin too, so a copied sh.exe keeps working.
        $script:MinimalBin = $null
        function Get-MinimalBin {
            if ($script:MinimalBin) { return $script:MinimalBin }
            $usrBin = ''
            if ($script:Sh) {
                $gitRoot = Split-Path (Split-Path $script:Sh -Parent) -Parent
                $candidate = Join-Path $gitRoot 'usr/bin'
                if (Test-Path (Join-Path $candidate 'timeout.exe')) { $usrBin = $candidate }
            }
            if (-not $usrBin) {
                Set-ItResult -Skipped -Because 'no Git usr/bin with timeout.exe found; cannot build a minimal command environment'
                $script:MinimalBin = ''
                return ''
            }
            $mb = New-TempDir 't2656-minimalbin'
            Get-ChildItem -LiteralPath $usrBin -File | Where-Object { $_.BaseName -ne 'timeout' } |
                Copy-Item -Destination $mb
            $script:MinimalBin = $mb
            $mb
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
            # Hermetic lock: the hook serializes vitest through a MACHINE-WIDE lock (default under
            # LOCALAPPDATA), so a run would queue behind (up to 1200 s) and contend with every other
            # agent's real pre-push. Each run gets its own private lock directory.
            if (-not $ExtraEnv.ContainsKey('AITRIAD_PREPUSH_LOCK_DIR')) {
                $lockDir = Join-Path ([IO.Path]::GetTempPath()) "t2656-lock-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
                $script:Temps.Add($lockDir)
                $ExtraEnv = $ExtraEnv.Clone(); $ExtraEnv['AITRIAD_PREPUSH_LOCK_DIR'] = $lockDir
            }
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
        # reach them). Used to prove the env var is NOT a trust anchor (Lead, t/2656#5).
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

        # A DECOY reg.exe (a shebang script named reg.exe) that answers every query with a forged
        # ProgramFilesDir value. It is placed EARLIER on PATH to prove the hook never looks reg.exe up on
        # PATH (TL ruling p/143#693): the real hook must ignore it. It is not a seam of the hook.
        function New-FakeRegDir([string]$ForgedWindowsValue) {
            $d = New-TempDir 't2656-fakereg'
            $scriptText = "#!/bin/sh`necho '    ProgramFilesDir    REG_SZ    $ForgedWindowsValue'`nexit 0`n"
            [IO.File]::WriteAllText((Join-Path $d 'reg.exe'), $scriptText.Replace("`r`n", "`n"))
            if (-not $IsWindows) { chmod +x (Join-Path $d 'reg.exe') }
            $d
        }
        # The real text of one shell function of the hook (single-line `name() { ... }` or a block ending at a line that is only `}` or `)`).
        function Get-HookFunctionText([string]$Name) {
            $lines = (Get-Content -LiteralPath (Join-Path $script:Src 'operations/devops/pre-push-checks.sh')) -replace "`r$", ''
            $start = -1
            for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -match ('^' + [regex]::Escape($Name) + '\(\) [\{\(]')) { $start = $i; break } }
            if ($start -lt 0) { throw "pre-push-checks.sh has no function $Name" }
            if ($lines[$start] -match '^\S+\(\) \{.*\}\s*$') { return $lines[$start] }
            $end = $start
            while ($end -lt $lines.Count -and $lines[$end] -notmatch '^[\}\)]\s*$') { $end++ }
            ($lines[$start..$end] -join "`n")
        }
        function ConvertTo-MsysPath([string]$WindowsPath) { $p = $WindowsPath -replace '\\', '/'; if ($p -match '^([A-Za-z]):(.*)$') { '/' + $Matches[1].ToLowerInvariant() + $Matches[2] } else { $p } }
        # Runs a body of shell in Git's sh with pwsh absent from PATH. Nothing here is a production seam: the TEXT of the real functions is loaded and
        # (for the discovery arms) ONLY the trust-anchor function is replaced, so every other decision runs as shipped.
        function Invoke-HookShell([string]$Body, [hashtable]$ExtraEnv = @{}) {
            $f = Join-Path ([IO.Path]::GetTempPath()) "t2656-harness-$([guid]::NewGuid().ToString('N').Substring(0, 8)).sh"
            $script:Temps.Add($f)
            [IO.File]::WriteAllText($f, ($Body -replace "`r`n", "`n"))
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = $script:Sh
            $psi.Arguments = "`"$($f -replace '\\', '/')`""
            $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.RedirectStandardInput = $true
            $psi.EnvironmentVariables['PATH'] = (Get-PathWithout 'pwsh')
            foreach ($k in $ExtraEnv.Keys) { $psi.EnvironmentVariables[$k] = [string]$ExtraEnv[$k] }
            $p = [System.Diagnostics.Process]::Start($psi)
            $p.StandardInput.Close()
            $so = $p.StandardOutput.ReadToEndAsync(); $se = $p.StandardError.ReadToEndAsync()
            if (-not $p.WaitForExit(180000)) { try { $p.Kill($true) } catch { }; throw 'the shell harness did not finish in 180 s' }
            [pscustomobject]@{ Code = $p.ExitCode; Out = (@($so.Result) + @($se.Result)) -join "`n" }
        }
        # discover_pwsh_for_vitest as shipped, with the trust anchor replaced: $Anchor is shell text for the body of _2656_registry_program_files.
        function Invoke-Discovery([string]$Anchor, [hashtable]$ExtraEnv = @{}, [string]$Prelude = '') {
            $globals = ((Get-Content -LiteralPath (Join-Path $script:Src 'operations/devops/pre-push-checks.sh')) -replace "`r$", '' | Where-Object { $_ -match '^PWSH_[A-Z_]+=' }) -join "`n"
            $fns = ('_2656_bounded', '_2656_verify_pwsh', '_2656_unexpected_executables', 'discover_pwsh_for_vitest' | ForEach-Object { Get-HookFunctionText $_ }) -join "`n"
            Invoke-HookShell ("OSTYPE=msys`n$globals`n$fns`n$Prelude`n_2656_registry_program_files() { $Anchor; }`ndiscover_pwsh_for_vitest`necho `"RESULT dir=[`$PWSH_FOR_VITEST_DIR]`"`n") $ExtraEnv
        }
        # The REAL _2656_registry_program_files with its two absolute-path constants pointed at a stub system directory (a stub cygpath, and a reg.exe script
        # inside the directory it names), to fault each of its decisions. Returns the shell's output and the function's own exit code.
        function Invoke-RegistryFunction([string]$CygpathBody, [string]$RegBody, [switch]$NoRegExe, [switch]$NoCygpath) {
            $sys = New-TempDir 't2656-sysdir'
            if (-not $NoRegExe) { [IO.File]::WriteAllText((Join-Path $sys 'reg.exe'), ($RegBody -replace "`r`n", "`n")) }
            $cyg = Join-Path $sys 'cygpath-stub'
            [IO.File]::WriteAllText($cyg, (("#!/bin/sh`n" + ($CygpathBody.Replace('@SYS@', (ConvertTo-MsysPath $sys))) + "`n") -replace "`r`n", "`n"))
            $cygPath = if ($NoCygpath) { '/no/such/cygpath' } else { ConvertTo-MsysPath $cyg }
            $fn = (Get-HookFunctionText '_2656_registry_program_files').Replace('/usr/bin/cygpath', $cygPath)
            if ($fn -eq (Get-HookFunctionText '_2656_registry_program_files')) { throw 'the function no longer names /usr/bin/cygpath: update this harness' }
            Invoke-HookShell "$fn`n_2656_registry_program_files; echo `"RC=`$?`"`n"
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

    It 'Windows: missing PATH with a real installed pwsh succeeds via the registry trust anchor, appends the install directory, and shadows nothing' {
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
        # Appending shadows nothing: with discovery off, every probe name resolves to the SAME
        # actual path as with discovery on, except the names the exposed install directory adds
        # (pwsh always; at most createdump — host-dependent: it also lives in other PATH
        # locations on some hosts). Appending never reorders or shadows an existing resolution.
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
        # NOTE: assign-then-count, never an inline `@($diff = Compare-Object …)` — an assignment
        # statement emits nothing to the pipeline, so the @() capture would be empty.
        $pwshOn = @($on | Where-Object { $_ -like 'pwsh=*' } | ForEach-Object { $_.Substring(5) })
        $pwshOn.Count | Should -Be 1
        $pwshOn[0] | Should -Match 'PowerShell/7/pwsh'
        @($off) -contains 'pwsh=absent' | Should -BeTrue
        foreach ($n in @('node', 'git', 'sh', 'pnpm')) {
            $vOn = @($on | Where-Object { $_ -like "$n=*" } | ForEach-Object { $_.Substring($n.Length + 1) })
            $vOff = @($off | Where-Object { $_ -like "$n=*" } | ForEach-Object { $_.Substring($n.Length + 1) })
            $vOn.Count | Should -Be 1
            $vOff.Count | Should -Be 1
            $vOn[0] | Should -Be $vOff[0]   # identity: the ACTUAL resolved path is unchanged
        }
        @($on) -contains 't2656-control-name=absent' | Should -BeTrue
        @($off) -contains 't2656-control-name=absent' | Should -BeTrue
        $diff = @(Compare-Object $on $off)
        $unexpected = @($diff | Where-Object { $_.InputObject -notmatch '^(pwsh|createdump)=' })
        $unexpected.Count | Should -Be 0
        @($diff | Where-Object { $_.InputObject -like 'pwsh=*' }).Count | Should -Be 2
    }

    It 'Windows: a valid-looking pwsh under an untrusted ProgramFiles override is NOT executed; the registry route succeeds' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        if (-not (Get-Command pwsh -ErrorAction SilentlyContinue)) { Set-ItResult -Skipped -Because 'no installed pwsh to discover' }
        $r = New-ScratchRepo
        # The child environment is cleared so the ProgramFiles override reaches the hook — and is
        # IGNORED: the trusted root comes from HKLM, not from the environment (Lead, t/2656#5).
        $fakeRoot = New-TempDir 't2656-fakeroot'
        $fakePsDir = Join-Path $fakeRoot 'PowerShell/7'
        New-Item -ItemType Directory -Path $fakePsDir | Out-Null
        # A candidate that is valid-LOOKING: it runs, prints 7, and would PASS verification if the
        # env var were a trust anchor. If the hook ever executed it, the marker appears.
        $marker = Join-Path ([IO.Path]::GetTempPath()) "t2656-fake-executed-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($marker)
        $markerMsys = '/' + $marker.Substring(0, 1) + '/' + ($marker.Substring(3) -replace '\\', '/')
        [IO.File]::WriteAllText((Join-Path $fakePsDir 'pwsh.exe'), "#!/bin/sh`ntouch '$markerMsys'`necho 7`n")
        $log = Join-Path ([IO.Path]::GetTempPath()) "t2656-log-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($log)
        $res = Invoke-ChecksIsolatedEnv $r (Get-PathWithout 'pwsh') @{
            ProgramFiles       = $fakeRoot
            AITRIAD_TEST_LOG   = $log
        }
        $res.Code | Should -Be 0
        $res.Out | Should -Match 't/2656: pwsh is not on PATH; discovered PowerShell 7 at'
        Test-Path -LiteralPath $marker | Should -BeFalse   # the untrusted candidate was NEVER executed
        $res.Out | Should -Not -Match 't2656-fakeroot'   # no diagnostic ever names the forged root
        (Get-Content $log) -contains 'pwsh-probe rc=0' | Should -BeTrue
    }

    It 'Windows: a DECOY reg.exe earlier on PATH is ignored (TL ruling, p/143#693): the real root is used and the decoy install is never executed' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        if (-not (Get-Command pwsh -ErrorAction SilentlyContinue)) { Set-ItResult -Skipped -Because 'no installed pwsh to discover' }
        $r = New-ScratchRepo
        $marker = Join-Path ([IO.Path]::GetTempPath()) "t2656-decoy-ran-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($marker)
        $decoyRoot = New-TempDir 't2656-decoyroot'
        $decoyDir = Join-Path $decoyRoot 'PowerShell/7'
        New-Item -ItemType Directory -Path $decoyDir | Out-Null
        # a decoy install that VERIFIES (prints 7) and records that it was executed
        [IO.File]::WriteAllText((Join-Path $decoyDir 'pwsh.exe'), "#!/bin/sh`necho ran >> '$(ConvertTo-MsysPath $marker)'`necho 7`n")
        $decoyReg = New-FakeRegDir "$decoyRoot"
        $res = Invoke-Checks $r "$decoyReg$($script:Sep)$(Get-PathWithout 'pwsh')" @{ AITRIAD_PREPUSH_MARKER_DIR = (New-TempDir 't2656-marker-decoy') }
        $res.Code | Should -Be 0
        $res.Out | Should -Match 't/2656: pwsh is not on PATH; discovered PowerShell 7 at'
        $res.Out | Should -Not -Match 'decoyroot'
        Test-Path -LiteralPath $marker | Should -BeFalse -Because 'the decoy pwsh.exe must never be executed'
        # NOT vacuous: were the decoy root the trust anchor, the same decoy WOULD be discovered and executed
        $anchored = Invoke-Discovery "printf '%s\n' '$decoyRoot'"
        $anchored.Out | Should -Match 'RESULT dir=\[/.*decoyroot.*PowerShell/7\]'
        Test-Path -LiteralPath $marker | Should -BeTrue
    }

    It 'Windows: the registry function (the REAL text, with its two absolute-path constants pointed at a stub system directory) faults closed on every bad answer and reads the value when it is good' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $cygOk = 'echo @SYS@'
        $ok = "#!/bin/sh`nprintf '%s\n' '    ProgramFilesDir    REG_SZ    C:\Test Root'`n"
        $good = Invoke-RegistryFunction $cygOk $ok
        $good.Out | Should -Match 'C:\\Test Root'
        $good.Out | Should -Match 'RC=0'
        # the 64-bit view fails, the plain view answers: the fallback reads it
        $fallback = Invoke-RegistryFunction $cygOk ("#!/bin/sh`nfor a in `"`$@`"; do [ `"`$a`" = '/reg:64' ] && exit 1; done`nprintf '%s\n' '    ProgramFilesDir    REG_SZ    C:\Plain View'`n")
        $fallback.Out | Should -Match 'C:\\Plain View'
        $fallback.Out | Should -Match 'RC=0'
        # every bad answer: no root, rc 1
        $bad = [ordered]@{
            'both views fail'            = (Invoke-RegistryFunction $cygOk "#!/bin/sh`nexit 1`n")
            'no REG_SZ line'             = (Invoke-RegistryFunction $cygOk "#!/bin/sh`nprintf '%s\n' '    ProgramFilesDir    REG_DWORD    0x1'`n")
            'a relative value'           = (Invoke-RegistryFunction $cygOk "#!/bin/sh`nprintf '%s\n' '    ProgramFilesDir    REG_SZ    ..\evil'`n")
            'a UNC value'                = (Invoke-RegistryFunction $cygOk "#!/bin/sh`nprintf '%s\n' '    ProgramFilesDir    REG_SZ    \\server\share'`n")
            'a bare drive path with no REG_SZ line' = (Invoke-RegistryFunction $cygOk "#!/bin/sh`nprintf '%s\n' 'C:\Bare Path'`n")
            'another registry type carrying a drive path' = (Invoke-RegistryFunction $cygOk "#!/bin/sh`nprintf '%s\n' '    ProgramFilesDir    REG_EXPAND_SZ    C:\Expand Root'`n")
            'an empty value'             = (Invoke-RegistryFunction $cygOk "#!/bin/sh`nprintf '%s\n' '    ProgramFilesDir    REG_SZ    '`n")
            'cygpath fails'              = (Invoke-RegistryFunction 'exit 1' $ok)
            'cygpath answers a relative dir' = (Invoke-RegistryFunction 'echo relative/dir' $ok)
            'cygpath answers nothing'    = (Invoke-RegistryFunction 'true' $ok)
            'reg.exe fails in both views but still prints a good line' = (Invoke-RegistryFunction $cygOk ($ok + "exit 1`n"))
            'no reg.exe in that dir'     = (Invoke-RegistryFunction $cygOk $ok -NoRegExe)
            'no cygpath at all'          = (Invoke-RegistryFunction $cygOk $ok -NoCygpath)
        }
        foreach ($k in $bad.Keys) {
            $bad[$k].Out | Should -Match 'RC=1' -Because $k
            $bad[$k].Out | Should -Not -Match 'C:\\' -Because "$k prints no root"
        }
    }

    It 'Windows: a trusted root that cannot be established fails closed with the actionable diagnostic and exposes nothing' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $res = Invoke-Discovery 'return 1'
        $res.Out | Should -Match 'WARN t/2656: pwsh is not on PATH and no verified PowerShell 7 installation was found'
        $res.Out | Should -Match 'the trusted root could not be established'
        $res.Out | Should -Match 'RESULT dir=\[\]'
    }

    It 'Windows: a registry value pointing at a root with no PS7 fails closed (not present)' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $empty = New-TempDir 't2656-emptyroot'
        $res = Invoke-Discovery "printf '%s\n' '$empty'"
        $res.Out | Should -Match 'WARN t/2656: pwsh is not on PATH and no verified PowerShell 7 installation was found'
        $res.Out | Should -Match 'not present'
        $res.Out | Should -Match 'winget install Microsoft\.PowerShell'
        $res.Out | Should -Match 'RESULT dir=\[\]'
    }

    It 'Windows: exposure is pinned to pwsh.exe and createdump.exe: a verified install with ANOTHER command file fails closed, the same install without it is accepted' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $mk = {
            param($Name, [bool]$WithHelper)
            $root = New-TempDir $Name
            $dir = Join-Path $root 'PowerShell/7'
            New-Item -ItemType Directory -Path $dir | Out-Null
            [IO.File]::WriteAllText((Join-Path $dir 'pwsh.exe'), "#!/bin/sh`necho 7`n")
            [IO.File]::WriteAllText((Join-Path $dir 'createdump.exe'), "#!/bin/sh`nexit 0`n")
            [IO.File]::WriteAllText((Join-Path $dir 'pwsh.dll'), 'not a command')
            [IO.File]::WriteAllText((Join-Path $dir 'Install-PowerShellRemoting.ps1'), '# not a PATHEXT command')
            if ($WithHelper) { [IO.File]::WriteAllText((Join-Path $dir 'Helper.CMD'), "@echo off`n") }
            $root
        }
        $good = Invoke-Discovery "printf '%s\n' '$(& $mk 't2656-exposegood' $false)'"
        $good.Out | Should -Match 't/2656: pwsh is not on PATH; discovered PowerShell 7 at'
        $good.Out | Should -Match 'RESULT dir=\[/.*PowerShell/7\]'
        $bad = Invoke-Discovery "printf '%s\n' '$(& $mk 't2656-exposebad' $true)'"
        $bad.Out | Should -Match 'WARN t/2656: pwsh is not on PATH and no verified PowerShell 7 installation was found'
        $bad.Out | Should -Match 'unexpected executable'
        $bad.Out | Should -Match 'Helper\.CMD'
        $bad.Out | Should -Match 'not exposed'
        $bad.Out | Should -Not -Match 'discovered PowerShell 7 at'
        $bad.Out | Should -Match 'RESULT dir=\[\]'
    }

    It 'Windows: (Lead t/2656#9) names starting with a dot or with TWO dots are enumerated: a command file hidden under any of them fails closed' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        foreach ($hidden in @('..evil.cmd', '.hidden.cmd', '...x.bat', '..a.exe', '.b.exe', '.cmd')) {
            $root = New-TempDir 't2656-hidden'
            $dir = Join-Path $root 'PowerShell/7'
            New-Item -ItemType Directory -Path $dir | Out-Null
            [IO.File]::WriteAllText((Join-Path $dir 'pwsh.exe'), "#!/bin/sh`necho 7`n")
            [IO.File]::WriteAllText((Join-Path $dir $hidden), "@echo off`n")
            $res = Invoke-Discovery "printf '%s\n' '$root'"
            $res.Out | Should -Match 'unexpected executable' -Because $hidden
            $res.Out | Should -Match ([regex]::Escape($hidden)) -Because "$hidden is named"
            $res.Out | Should -Match 'RESULT dir=\[\]' -Because $hidden
        }
        # a dot-named file with no command extension is enumerated and allowed
        $root = New-TempDir 't2656-hiddenok'
        $dir = Join-Path $root 'PowerShell/7'
        New-Item -ItemType Directory -Path $dir | Out-Null
        [IO.File]::WriteAllText((Join-Path $dir 'pwsh.exe'), "#!/bin/sh`necho 7`n")
        [IO.File]::WriteAllText((Join-Path $dir '..data.json'), '{}')
        [IO.File]::WriteAllText((Join-Path $dir '.hidden.txt'), 'x')
        (Invoke-Discovery "printf '%s\n' '$root'").Out | Should -Match 'RESULT dir=\[/.*PowerShell/7\]'
    }

    It 'Windows: (Lead t/2656#9) a directory that cannot be LISTED is never read as clean: a REAL ACL that denies only list-directory, and a listing that fails or disagrees' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $root = New-TempDir 't2656-acl'
        $dir = Join-Path $root 'PowerShell/7'
        New-Item -ItemType Directory -Path $dir | Out-Null
        [IO.File]::WriteAllText((Join-Path $dir 'pwsh.exe'), "#!/bin/sh`necho 7`n")
        [IO.File]::WriteAllText((Join-Path $dir 'Helper.CMD'), "@echo off`n")   # a command file that a clean listing WOULD flag
        $me = "$env:USERDOMAIN\$env:USERNAME"
        $denied = $false
        try {
            & icacls $dir /deny "${me}:(RD)" | Out-Null
            $denied = $true
            # preconditions that make this the Lead's scenario: listing is refused, yet the file can still be reached and run
            { Get-ChildItem -LiteralPath $dir -Force -ErrorAction Stop } | Should -Throw
            Test-Path -LiteralPath (Join-Path $dir 'pwsh.exe') | Should -BeTrue
            $res = Invoke-Discovery "printf '%s\n' '$root'"
            $res.Out | Should -Match 'verified, but its directory could not be listed completely'
            $res.Out | Should -Match 'not exposed'
            $res.Out | Should -Not -Match 'discovered PowerShell 7 at'
            $res.Out | Should -Match 'RESULT dir=\[\]'
        } finally {
            if ($denied) { & icacls $dir /remove:d $me | Out-Null }
        }
        # the same directory once listing is allowed again is judged on its content (the Helper.CMD is flagged)
        (Invoke-Discovery "printf '%s\n' '$root'").Out | Should -Match 'Helper\.CMD'
        # a listing that FAILS (ls returns non-zero) fails closed, whatever the glob would have found
        $clean = New-TempDir 't2656-lsfail'
        $cleanDir = Join-Path $clean 'PowerShell/7'
        New-Item -ItemType Directory -Path $cleanDir | Out-Null
        [IO.File]::WriteAllText((Join-Path $cleanDir 'pwsh.exe'), "#!/bin/sh`necho 7`n")
        (Invoke-Discovery "printf '%s\n' '$clean'").Out | Should -Match 'RESULT dir=\[/.*PowerShell/7\]'   # the control: clean and listable
        $failing = Invoke-Discovery "printf '%s\n' '$clean'" @{} 'ls() { return 1; }'
        $failing.Out | Should -Match 'could not be listed completely'
        $failing.Out | Should -Match 'RESULT dir=\[\]'
        # a listing that DISAGREES with the glob (an entry the glob cannot see) fails closed
        $disagree = Invoke-Discovery "printf '%s\n' '$clean'" @{} "ls() { printf 'pwsh.exe\nghost-entry\n'; }"
        $disagree.Out | Should -Match 'could not be listed completely'
        $disagree.Out | Should -Match 'RESULT dir=\[\]'
    }

    It 'Windows: (Lead t/2656#9) the command-extension set is the default list UNION the caller PATHEXT, and a junk PATHEXT breaks nothing' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $root = New-TempDir 't2656-pathext'
        $dir = Join-Path $root 'PowerShell/7'
        New-Item -ItemType Directory -Path $dir | Out-Null
        [IO.File]::WriteAllText((Join-Path $dir 'pwsh.exe'), "#!/bin/sh`necho 7`n")
        [IO.File]::WriteAllText((Join-Path $dir 'tool.mjs'), 'x')
        [IO.File]::WriteAllText((Join-Path $dir 'runner.PY'), 'x')
        $anchor = "printf '%s\n' '$root'"
        # the default list does not know .mjs or .py: with the standard PATHEXT they are not command names, so the install is accepted
        (Invoke-Discovery $anchor @{ PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC' }).Out | Should -Match 'RESULT dir=\[/.*PowerShell/7\]'
        # a customized PATHEXT makes them command names: both are flagged, case-insensitively, with or without the leading dot
        $custom = Invoke-Discovery $anchor @{ PATHEXT = '.COM;.EXE;.MJS;py;' }
        $custom.Out | Should -Match 'unexpected executable'
        $custom.Out | Should -Match 'tool\.mjs'
        $custom.Out | Should -Match 'runner\.PY'
        $custom.Out | Should -Match 'RESULT dir=\[\]'
        # the default list is a FLOOR: an empty or missing PATHEXT does not un-pin .CMD
        [IO.File]::WriteAllText((Join-Path $dir 'Helper.CMD'), "@echo off`n")
        foreach ($pe in @('', ';;', '.', '.bad name;*;..;./x')) {
            $r = Invoke-Discovery $anchor @{ PATHEXT = $pe }
            $r.Out | Should -Match 'Helper\.CMD' -Because "PATHEXT='$pe'"
            $r.Out | Should -Match 'RESULT dir=\[\]' -Because "PATHEXT='$pe'"
        }
    }

    It 'Windows: a hanging candidate is bounded by the probe timeout, fails closed, and the run completes' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        # The trust-anchor function is stubbed to point at a root whose pwsh.exe hangs forever. The probe must be BOUNDED (coreutils timeout): the run
        # completes in seconds instead of holding the vitest lock for the hang's lifetime, and discovery fails closed.
        $hangRoot = New-TempDir 't2656-hangroot'
        $hangPsDir = Join-Path $hangRoot 'PowerShell/7'
        New-Item -ItemType Directory -Path $hangPsDir | Out-Null
        [IO.File]::WriteAllText((Join-Path $hangPsDir 'pwsh.exe'), "#!/bin/sh`nsleep 600`n")
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $res = Invoke-Discovery "printf '%s\n' '$hangRoot'" @{ AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT = '2' }
        $sw.Stop()
        $res.Out | Should -Match 'WARN t/2656: pwsh is not on PATH and no verified PowerShell 7 installation was found'
        $res.Out | Should -Match 'present, failed verification'
        $res.Out | Should -Match 'RESULT dir=\[\]'
        $sw.Elapsed.TotalSeconds | Should -BeLessThan 120   # bounded: the hang never holds the run
    }

    It 'Windows: (Lead t/2916#21) a RELATIVE system directory is refused even when a reg.exe answers there' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'the harness runs the hook functions under Git sh' }
        $root = New-TempDir 't2656-rel'
        New-Item -ItemType Directory -Path (Join-Path $root 'rel') | Out-Null
        [IO.File]::WriteAllText((Join-Path $root 'rel/reg.exe'), "#!/bin/sh`nprintf '%s\n' '    ProgramFilesDir    REG_SZ    C:\Test Root'`n")
        $cyg = Join-Path $root 'cygpath-stub'
        [IO.File]::WriteAllText($cyg, "#!/bin/sh`necho `"`$STUB_SYSDIR`"`n")
        $fn = (Get-HookFunctionText '_2656_registry_program_files').Replace('/usr/bin/cygpath', (ConvertTo-MsysPath $cyg))
        $body = "cd '$(ConvertTo-MsysPath $root)'`n$fn`n_2656_registry_program_files; echo `"RC=`$?`"`n"
        $control = Invoke-HookShell $body @{ STUB_SYSDIR = (ConvertTo-MsysPath (Join-Path $root 'rel')) }
        $control.Out | Should -Match 'RC=0' -Because 'the same reg.exe is accepted through an absolute directory'
        $r = Invoke-HookShell $body @{ STUB_SYSDIR = 'rel' }
        $r.Out | Should -Match 'RC=1'
        $r.Out | Should -Not -Match 'C:\\'
    }

    It 'Windows: (Lead t/2916#21) a probe timeout of 0 is refused: coreutils reads 0 as NO limit' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $res = Invoke-Discovery 'return 1' @{ AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT = '0' }
        $res.Out | Should -Match "AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT='0' is not a positive integer; using 20s"
    }

    It 'Windows: (Lead t/2916#21) a candidate is accepted only when the probe exits 0 AND reports major version 7' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        # The trust-anchor function is stubbed to a root whose pwsh.exe is a script with a chosen answer and exit code; the control proves this harness CAN accept a candidate.
        foreach ($c in @(
            @{ Name = 'reports 7, exit 0 (control)'; Body = "echo 7"; Accept = $true }
            @{ Name = 'a working candidate that reports 5'; Body = "echo 5"; Accept = $false }
            @{ Name = 'a working candidate that reports 70'; Body = "echo 70"; Accept = $false }
            @{ Name = 'a FAILING probe that still prints 7'; Body = "echo 7`nexit 3"; Accept = $false }
        )) {
            $root = New-TempDir 't2656-version'
            $dir = Join-Path $root 'PowerShell/7'
            New-Item -ItemType Directory -Path $dir | Out-Null
            [IO.File]::WriteAllText((Join-Path $dir 'pwsh.exe'), "#!/bin/sh`n$($c.Body)`n")
            $res = Invoke-Discovery "printf '%s\n' '$root'" @{}
            if ($c.Accept) { $res.Out | Should -Match 'discovered PowerShell 7 at' -Because $c.Name }
            else {
                $res.Out | Should -Match 'present, failed verification' -Because $c.Name
                $res.Out | Should -Match 'RESULT dir=\[\]' -Because $c.Name
            }
        }
    }

    It 'Windows: (Lead t/2916#21) on a non-Windows OSTYPE discovery does nothing: no candidate, no WARN' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'the harness runs the hook functions under Git sh' }
        $res = Invoke-Discovery "echo CONSULTED" @{} 'OSTYPE=linux-gnu'
        $res.Out | Should -Match 'RESULT dir=\[\]'
        $res.Out | Should -Not -Match 't/2656|CONSULTED'
    }

    It 'Windows: (Lead t/2916#23) the CHECKED-IN hook run whole refuses every bad trust or probe answer: only the programs it calls are stand-ins' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        # The hook calls /usr/bin/cygpath by absolute path, so no PATH or function trick reaches it. A private copy of Git's runtime has its own
        # /usr/bin: there cygpath is a stand-in, and the hook file is copied byte for byte and run whole.
        # $script:Sh is <git>/bin/sh.exe or <git>/usr/bin/sh.exe: take whichever directory holds the runtime.
        $usrBin = @((Split-Path $script:Sh -Parent), (Join-Path (Split-Path (Split-Path $script:Sh -Parent) -Parent) 'usr/bin')) |
            Where-Object { Test-Path (Join-Path $_ 'cygpath.exe') } | Select-Object -First 1
        if (-not $usrBin) { Set-ItResult -Skipped -Because "no Git usr/bin to copy beside $($script:Sh)"; return }
        $gitRoot = Split-Path (Split-Path $usrBin -Parent) -Parent
        $root = New-TempDir 't2656-msysroot'
        New-Item -ItemType Directory -Path "$root/usr/bin", "$root/etc", "$root/tmp" | Out-Null
        Get-ChildItem -LiteralPath $usrBin -File | Where-Object Name -ne 'cygpath.exe' | Copy-Item -Destination "$root/usr/bin"
        Copy-Item (Join-Path $gitRoot 'etc/fstab') "$root/etc"
        [IO.File]::WriteAllText("$root/usr/bin/cygpath", "#!/bin/sh`necho `"`$STUB_SYSDIR`"`n")
        # the private runtime's own tools come first: the caller's PATH may hold no sed, or Windows' own timeout.exe (TL review of #8341)
        $hookPath = ("$root/usr/bin" -replace '/', '\') + $script:Sep + (Get-PathWithout 'pwsh')
        # a new repo per run: a repo the hook already passed once is not tested again (delta run)
        $newRepo = { $r = New-ScratchRepo; New-Item -ItemType Directory -Path "$r/rel" | Out-Null; $r }
        $sysDir = New-TempDir 't2656-sys'
        $pf = New-TempDir 't2656-pf'
        New-Item -ItemType Directory -Path "$pf/PowerShell/7" | Out-Null
        $reg = { param($Line, $Exit = 0) "#!/bin/sh`nprintf '%s\n' '$Line'`nexit $Exit`n" }
        $good = "    ProgramFilesDir    REG_SZ    $pf"
        $sys = ConvertTo-MsysPath $sysDir
        $cases = @(
            @{ Name = 'control: REG_SZ, reports 7, exit 0'; Line = $good; Accept = $true }
            @{ Name = 'another registry type carrying a drive path'; Line = "    ProgramFilesDir    REG_EXPAND_SZ    $pf" }
            @{ Name = 'a bare drive path with no REG_SZ line'; Line = "$pf" }
            @{ Name = 'reg.exe fails but still prints a good line'; Line = $good; RegExit = 1 }
            @{ Name = 'a relative system directory holding a reg.exe'; Line = $good; SysDir = 'rel' }
            @{ Name = 'the candidate reports 5'; Line = $good; Body = 'echo 5' }
            @{ Name = 'the candidate reports 70'; Line = $good; Body = 'echo 70' }
            @{ Name = 'a FAILING probe that still prints 7'; Line = $good; Body = "echo 7`nexit 3" }
        )
        $realSh = $script:Sh
        try {
            $script:Sh = "$root/usr/bin/sh.exe"
            foreach ($c in $cases) {
                $repo = & $newRepo
                $body = $c.Body ?? 'echo 7'
                [IO.File]::WriteAllText("$pf/PowerShell/7/pwsh.exe", "#!/bin/sh`n$body`n")
                $text = & $reg $c.Line ($c.RegExit ?? 0)
                [IO.File]::WriteAllText("$sysDir/reg.exe", $text)
                [IO.File]::WriteAllText("$repo/rel/reg.exe", $text)
                $res = Invoke-Checks $repo $hookPath @{ STUB_SYSDIR = ($c.SysDir ?? $sys); AITRIAD_TEST_LOG = (Join-Path $root 'log.txt') }
                if ($c.Accept) {
                    $res.Out | Should -Match 'discovered PowerShell 7 at' -Because "$($c.Name): $($res.Out)"
                    $res.Code | Should -Be 0 -Because $c.Name
                } else {
                    $res.Out | Should -Match 'no verified PowerShell 7 installation was found' -Because "$($c.Name): $($res.Out)"
                    $res.Out | Should -Not -Match 'discovered PowerShell 7 at' -Because $c.Name
                    $res.Code | Should -Be 1 -Because $c.Name
                }
            }
            [IO.File]::WriteAllText("$pf/PowerShell/7/pwsh.exe", "#!/bin/sh`necho 7`n")
            [IO.File]::WriteAllText("$sysDir/reg.exe", (& $reg $good))
            $repo = & $newRepo
            $zero = Invoke-Checks $repo $hookPath @{ STUB_SYSDIR = $sys; AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT = '0'; AITRIAD_TEST_LOG = (Join-Path $root 'log.txt') }
            $zero.Out | Should -Match "AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT='0' is not a positive integer; using 20s"
            # non-Windows: bash keeps an inherited OSTYPE, so the hook takes its other arm with the same good answers
            $repo = & $newRepo
            $other = Invoke-Checks $repo $hookPath @{ STUB_SYSDIR = $sys; OSTYPE = 'linux-gnu'; AITRIAD_TEST_LOG = (Join-Path $root 'log.txt') }
            $other.Out | Should -Not -Match 't/2656' -Because $other.Out
            $other.Code | Should -Be 1 -Because $other.Out
        } finally { $script:Sh = $realSh }
    }

    It 'Windows: a failing coreutils timeout (exit 125) fails closed' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $r = New-ScratchRepo
        # Simulate a FAILING coreutils `timeout`. Git's sh.exe unconditionally prepends its own
        # /usr/bin (where the real timeout.exe lives) to every child's PATH — empirical: even
        # `env -i` cannot remove it — so PATH order cannot shadow it. bash's exported-function
        # import (BASH_FUNC_<name>%%) can: the function is imported into the hook's sh and
        # shadows the PATH lookup, exactly as a broken timeout would behave from the hook's
        # point of view (the probe fails; discovery must fail closed, never run unbounded).
        $log = Join-Path ([IO.Path]::GetTempPath()) "t2656-log-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($log)
        [Environment]::SetEnvironmentVariable('BASH_FUNC_timeout%%', '() { return 125; }', 'Process')
        try {
            $res = Invoke-Checks $r (Get-PathWithout 'pwsh') @{ AITRIAD_TEST_LOG = $log }
            $res.Code | Should -Be 1
            $res.Out | Should -Match 'WARN t/2656: pwsh is not on PATH and no verified PowerShell 7 installation was found'
            $res.Out | Should -Match 'present, failed verification'
            (Get-Content $log) -contains 'pwsh-missing' | Should -BeTrue
        } finally {
            [Environment]::SetEnvironmentVariable('BASH_FUNC_timeout%%', $null, 'Process')
        }
    }

    It 'Windows: coreutils timeout absent from PATH fails closed instead of running an unbounded probe' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        $r = New-ScratchRepo
        # Simulate an ABSENT coreutils `timeout`. Git's sh.exe unconditionally prepends its own
        # /usr/bin (where the real timeout.exe lives) to every child's PATH, so stripping it from
        # the inherited PATH cannot make `timeout` unresolvable. An exported `command` function
        # that refuses `command -v timeout` makes the hook's own bounded-probe precondition fail —
        # exactly the condition the hook checks — while every other command lookup passes through
        # to the builtin unchanged.
        $log = Join-Path ([IO.Path]::GetTempPath()) "t2656-log-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($log)
        $shim = '() { if [ "$1" = "-v" ] && [ "$2" = "timeout" ]; then return 1; fi; builtin command "$@"; }'
        [Environment]::SetEnvironmentVariable('BASH_FUNC_command%%', $shim, 'Process')
        try {
            $res = Invoke-Checks $r (Get-PathWithout 'pwsh') @{ AITRIAD_TEST_LOG = $log }
            $res.Code | Should -Be 1
            $res.Out | Should -Match "coreutils 'timeout' is not on PATH"
            $res.Out | Should -Match 'failing closed'
            (Get-Content $log) -contains 'pwsh-missing' | Should -BeTrue
        } finally {
            [Environment]::SetEnvironmentVariable('BASH_FUNC_command%%', $null, 'Process')
        }
    }

    It 'Windows: an invalid probe-timeout value WARNs and falls back to the default' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        if (-not (Get-Command pwsh -ErrorAction SilentlyContinue)) { Set-ItResult -Skipped -Because 'no installed pwsh to discover' }
        $r = New-ScratchRepo
        $log = Join-Path ([IO.Path]::GetTempPath()) "t2656-log-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($log)
        $res = Invoke-Checks $r (Get-PathWithout 'pwsh') @{
            AITRIAD_TEST_LOG                    = $log
            AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT = 'abc'
        }
        $res.Out | Should -Match "AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT='abc' is not a positive integer; using 20s"
        $res.Code | Should -Be 0
        $res.Out | Should -Match 't/2656: pwsh is not on PATH; discovered PowerShell 7 at'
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

    It 'the delta route: a second changed file narrows the retry to the delta, and discovery still succeeds' {
        if (-not $IsWindows) { Set-ItResult -Skipped -Because 'discovery is Windows-only (the hook gates on $OSTYPE)' }
        if (-not (Get-Command pwsh -ErrorAction SilentlyContinue)) { Set-ItResult -Skipped -Because 'no installed pwsh to discover' }
        $r = New-ScratchRepo
        $markerDir = New-TempDir 't2656-marker-delta'
        $log = Join-Path ([IO.Path]::GetTempPath()) "t2656-log-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($log)
        $probe1 = Join-Path ([IO.Path]::GetTempPath()) "t2656-probe-d1-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($probe1)
        $res1 = Invoke-Checks $r (Get-PathWithout 'pwsh') @{
            AITRIAD_TEST_LOG            = $log
            AITRIAD_TEST_PROBE_FILE     = $probe1
            AITRIAD_PREPUSH_MARKER_DIR = $markerDir
        }
        $res1.Code | Should -Be 0
        # Move HEAD: a second change to the same file narrows the retry to the delta (the camp
        # baseline test is not in the scratch repo, so the delta list is exactly the one file).
        $f = Join-Path $r 'taxonomy-editor/src/a.ts'
        [IO.File]::WriteAllText($f, "export const a = 2;`n")
        & git -C $r add -- taxonomy-editor/src/a.ts
        & git -C $r -c user.email=t@example.invalid -c user.name=t commit -q -m change2
        $probe2 = Join-Path ([IO.Path]::GetTempPath()) "t2656-probe-d2-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Temps.Add($probe2)
        $res2 = Invoke-Checks $r (Get-PathWithout 'pwsh') @{
            AITRIAD_TEST_LOG            = $log
            AITRIAD_TEST_PROBE_FILE     = $probe2
            AITRIAD_PREPUSH_MARKER_DIR = $markerDir
        }
        $res2.Code | Should -Be 0
        $res2.Out | Should -Match 'delta run: 1 files'
        $res2.Out | Should -Match 't/2656: pwsh is not on PATH; discovered PowerShell 7 at'
        @(Get-Content $probe2 | Where-Object { $_ -like 'pwsh=*' -and $_ -notlike 'pwsh=absent' }).Count | Should -Be 1
    }
}