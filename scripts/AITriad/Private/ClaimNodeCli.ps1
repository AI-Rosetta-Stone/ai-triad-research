# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1453#7 (design approved by the TL): the PowerShell side of Shared Lib's JSON-lines bridges (lib/entities/cli.ts for E4, lib/translation/cli.ts for E5;
# protocol lib/claims/jsonLinesBridge.ts). One long-lived child process per pass run, started once (the ONNX model is slow to load): one JSON object
# per line on stdin, one per line on stdout; every reply echoes the request id, and replies are matched BY ID, not by order. Logs are on the child's
# stderr, which is drained so a full pipe cannot stall it. Rulings (TL): restart the child ONCE when it dies or stops answering, resend what was unanswered,
# and on a second failure halt with a resumable error (the pass's ledger checkpoints keep what was done).
#
#   Start-ClaimNodeCli   start the child               -> a session object
#   Invoke-ClaimNodeCli  send requests, return replies  (matched by id; per-line {error} replies are returned, not thrown)
#   Stop-ClaimNodeCli    close stdin, wait, kill if it will not exit

function Start-ClaimNodeCli {
    <#
    .SYNOPSIS
        Starts a bridge child. -FilePath/-ArgumentList are the command (production: npx.cmd or node with 'tsx lib/entities/cli.ts --entities <file>';
        tests: a mock node script). Returns { Process; Spec; Restarts; Stderr }.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$FilePath, [string[]]$ArgumentList = @(), [string]$WorkingDirectory, [int]$TimeoutSeconds = 120)
    Set-StrictMode -Version Latest
    # A bare command name is resolved to its full path first: Windows' npx.cmd started by name (not by path) looks for npm relative to the
    # WORKING DIRECTORY and dies with MODULE_NOT_FOUND (found on the first real run of lib/entities/cli.ts under this client).
    if (-not [System.IO.Path]::IsPathRooted($FilePath)) {
        $found = @(Get-Command -Name $FilePath -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($found.Count -eq 0) { throw (New-ActionableError -AsErrorRecord -Goal 'Start a bridge process' -Problem "'$FilePath' is not on PATH." -Location 'ClaimNodeCli.ps1: Start-ClaimNodeCli' -NextSteps @('Install Node.js, or pass a full path')) }
        $FilePath = $found[0].Source
    }
    $session = [pscustomobject]@{ Process = $null; Spec = @{ FilePath = $FilePath; ArgumentList = @($ArgumentList); WorkingDirectory = $WorkingDirectory }; Restarts = 0; SliceSize = 8; StderrBuf = [System.IO.MemoryStream]::new(); StderrPump = $null; TimeoutSeconds = $TimeoutSeconds }
    Start-ClaimNodeProcess -Session $session
    $session
}

function Start-ClaimNodeProcess {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Session)
    Set-StrictMode -Version Latest
    $utf8 = [System.Text.UTF8Encoding]::new($false)
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $Session.Spec.FilePath
    foreach ($a in $Session.Spec.ArgumentList) { $psi.ArgumentList.Add($a) }
    if ($Session.Spec.WorkingDirectory) { $psi.WorkingDirectory = $Session.Spec.WorkingDirectory }
    $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $psi.StandardInputEncoding = $utf8; $psi.StandardOutputEncoding = $utf8; $psi.StandardErrorEncoding = $utf8
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
    try { $p = [System.Diagnostics.Process]::Start($psi) }
    catch {
        throw (New-ActionableError -AsErrorRecord -Goal 'Start a bridge process' -Problem "Could not start '$($Session.Spec.FilePath)': $($_.Exception.Message)" -Location 'ClaimNodeCli.ps1: Start-ClaimNodeProcess' -NextSteps @('Check that node and npx are on PATH and the repo checkout has lib/', 'Run the command by hand to see its error'))
    }
    # Drain stderr with a pure .NET copy (no script block: an event handler has no runspace on the pool thread).
    $Session.StderrPump = $p.StandardError.BaseStream.CopyToAsync($Session.StderrBuf)
    $Session.Process = $p
}

function Invoke-ClaimNodeCli {
    <#
    .SYNOPSIS
        Sends the requests (each a hashtable/object with a unique string id) and returns the replies as objects, in the order of the requests, matched by id.
        Requests go out in one batch and replies are read until every id is answered or -TimeoutSeconds passes with nothing new. A per-line error
        reply is returned as it is (it has an error property). On a dead child, EOF or a timeout the child is restarted ONCE and the unanswered requests are
        resent; a second failure throws an ActionableError (resumable). A reply with an id nobody asked for is a protocol error.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Session, [Parameter(Mandatory)][object[]]$Requests)
    Set-StrictMode -Version Latest
    $ids = @($Requests | ForEach-Object { [string]$_.id })
    if (@($ids | Select-Object -Unique).Count -ne $ids.Count -or ($ids | Where-Object { -not $_ })) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Send bridge requests' -Problem 'Request ids must be unique, non-empty strings.' -Location 'ClaimNodeCli.ps1: Invoke-ClaimNodeCli' -NextSteps @('Use the document id or a counter as the id'))
    }
    $byId = @{}; foreach ($r in $Requests) { $byId[[string]$r.id] = ($r | ConvertTo-Json -Compress -Depth 8) }
    $got = @{}
    $restarted = $false
    while ($got.Count -lt $ids.Count) {
        $pending = @($ids | Where-Object { -not $got.ContainsKey($_) })
        $failure = $null
        try {
            $p = $Session.Process
            if ($p.HasExited) { throw 'the child process has exited' }
            # The write runs as an ASYNC task while this thread reads replies: a child that writes a reply synchronously (a Windows pipe in node) stops reading
            # stdin until its reply is taken, so writing the whole batch first and reading afterwards deadlocks once replies and requests outgrow the pipe
            # buffers (t/1412 pilot hang). Slices keep one batch from queueing unbounded. A write that never completes is bounded by the timeout.
            for ($off = 0; $off -lt $pending.Count; $off += $Session.SliceSize) {
                $slice = @($pending[$off..([Math]::Min($off + $Session.SliceSize, $pending.Count) - 1)])
                $wtask = $p.StandardInput.WriteAsync((($slice | ForEach-Object { $byId[$_] + "`n" }) -join ''))
                $left = @($slice | Where-Object { -not $got.ContainsKey($_) })
                while ($left.Count -gt 0) {
                    $task = $p.StandardOutput.ReadLineAsync()
                    if (-not $task.Wait([TimeSpan]::FromSeconds($Session.TimeoutSeconds))) { throw "no reply within $($Session.TimeoutSeconds) s" }
                    $line = $task.Result
                    if ($null -eq $line) { throw 'the child closed its output (EOF)' }
                    if (-not $line.Trim()) { continue }
                    if (-not $line.TrimStart().StartsWith('{')) {
                        # A reply is always a JSON object line; anything else is console noise from the child's native code.
                        Write-Warning "Invoke-ClaimNodeCli: skipped a non-JSON stdout line from the bridge: $($line.Substring(0, [Math]::Min(120, $line.Length)))"
                        continue
                    }
                    $o = $line | ConvertFrom-Json
                    $rid = if ($o.PSObject.Properties['id']) { [string]$o.id } else { '' }
                    if (-not $byId.ContainsKey($rid)) { throw (New-ActionableError -AsErrorRecord -Goal 'Read a bridge reply' -Problem "A reply carries id '$rid', which no pending request has: $($line.Substring(0, [Math]::Min(200, $line.Length)))" -Location 'ClaimNodeCli.ps1: Invoke-ClaimNodeCli' -NextSteps @('This is a protocol fault in the bridge; do not retry')) }
                    $got[$rid] = $o
                    $left = @($slice | Where-Object { -not $got.ContainsKey($_) })
                }
                if (-not $wtask.Wait([TimeSpan]::FromSeconds($Session.TimeoutSeconds))) { throw "the bridge did not take the request within $($Session.TimeoutSeconds) s" }
            }
        }
        catch {
            if ($_.Exception.Message -like '*carries id*') { throw }
            $failure = $_.Exception.Message
        }
        if ($failure) {
            $err = Get-ClaimNodeCliStderrTail -Session $Session
            # Diagnostics for a dying bridge (Shared Lib, p/95#78): was the child already gone before this call wrote (exited_before_write), its exit code
            # (-1073741819 = 0xC0000005, a native crash), and the FULL stderr in a file, not only its tail.
            $exitInfo = try { $pp = $Session.Process; if ($pp.WaitForExit(2000)) { "exit code $($pp.ExitCode)" } else { 'child still running' } } catch { 'exit code unknown' }
            $errFile = try { $ef = Join-Path ([System.IO.Path]::GetTempPath()) ("claim-bridge-stderr-$([guid]::NewGuid().ToString('N')).log"); [System.IO.File]::WriteAllBytes($ef, $Session.StderrBuf.ToArray()); $ef } catch { '' }
            $err = "$err [$exitInfo; full stderr: $errFile]"
            if ($restarted) {
                throw (New-ActionableError -AsErrorRecord -Goal 'Run a bridge pass' -Problem "The bridge failed twice ($failure). Last stderr: $err" -Location 'ClaimNodeCli.ps1: Invoke-ClaimNodeCli' -NextSteps @('Fix the cause and rerun the pass with the same ledger: finished units are checkpointed and are not sent again'))
            }
            Write-Warning "Invoke-ClaimNodeCli: $failure; restarting the bridge once and resending $($pending.Count) unanswered request(s). Last stderr: $err"
            Stop-ClaimNodeCli -Session $Session -Kill
            Start-ClaimNodeProcess -Session $Session
            $Session.Restarts++; $restarted = $true
        }
    }
    @($ids | ForEach-Object { $got[$_] })
}

function Get-ClaimNodeCliStderrTail {
    # The last few stderr lines the child wrote (diagnostics only).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Session, [int]$Lines = 5)
    $text = [System.Text.Encoding]::UTF8.GetString($Session.StderrBuf.ToArray())
    (@($text -split "`r?`n" | Where-Object { $_ } | Select-Object -Last $Lines) -join ' | ')
}

function Stop-ClaimNodeCli {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Session, [switch]$Kill)
    Set-StrictMode -Version Latest
    $p = $Session.Process
    if ($null -eq $p) { return }
    try {
        if (-not $p.HasExited) {
            if (-not $Kill) { try { $p.StandardInput.Close() } catch { Write-Verbose "stdin already closed: $($_.Exception.Message)" } }
            if ($Kill -or -not $p.WaitForExit(5000)) { $p.Kill($true); [void]$p.WaitForExit(5000) }
        }
    }
    finally { $p.Dispose(); $Session.Process = $null }
}

function Get-ClaimBridgeLaunch {
    <#
    .SYNOPSIS
        The Start-ClaimNodeCli arguments for Shared Lib's production bridges: `npx tsx <abs lib/entities/cli.ts> --entities <registry>` and
        `npx tsx <abs lib/translation/cli.ts> --dictionary <dir>`. The script path is ABSOLUTE and the working directory is lib/: a relative script path
        is resolved against the workspace root by tsx under pnpm and was not found (first real run, t/1453).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][ValidateSet('entities', 'translation')][string]$Bridge, [Parameter(Mandatory)][string]$DataPath, [string]$Statuses)
    Set-StrictMode -Version Latest
    $lib = Join-Path $script:RepoRoot 'lib'
    $cli = Join-Path (Join-Path $lib $Bridge) 'cli.ts'
    if (-not (Test-Path -LiteralPath $cli -PathType Leaf)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Launch a bridge' -Problem "No bridge at $cli." -Location 'ClaimNodeCli.ps1: Get-ClaimBridgeLaunch' -NextSteps @('Run from a repo checkout that has lib/ (Shared Lib t/1459)'))
    }
    $args2 = @('tsx', $cli) + $(if ($Bridge -eq 'entities') { @('--entities', $DataPath) + $(if ($Statuses) { @('--statuses', $Statuses) } else { @() }) } else { @('--dictionary', $DataPath) })
    @{ FilePath = 'npx.cmd'; ArgumentList = $args2; WorkingDirectory = $lib }
}
