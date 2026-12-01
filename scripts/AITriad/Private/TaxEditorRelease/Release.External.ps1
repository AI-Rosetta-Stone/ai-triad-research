# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease: the one seam every external process and HTTP call goes through (prompt §5.4).
# Pester mocks Invoke-External and Invoke-ReleaseHttp; nothing else in the release code starts a process
# or opens a socket. Dot-sourced by AITriad.psm1; not exported.

function Get-ReleaseUtcNow {
    # The injectable clock (prompt §9). Stall tests mock this so they run in milliseconds.
    [CmdletBinding()]
    param()
    [datetime]::UtcNow
}

function Start-ReleaseSleep {
    # The injectable sleep. Tests mock it to advance the mocked clock instead of waiting.
    [CmdletBinding()]
    param([Parameter(Mandatory)][double]$Seconds)
    if ($Seconds -gt 0) { Start-Sleep -Milliseconds ([int][math]::Ceiling($Seconds * 1000)) }
}

function Get-ReleaseRedactedText {
    # Strips token-shaped values before anything is logged (prompt §8: never print secret values).
    [CmdletBinding()]
    param([AllowNull()][AllowEmptyString()][string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return $Text }
    $t = $Text -replace '\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})', '<redacted-token>'
    $t = $t -replace '(?i)(authorization:\s*(bearer|token)\s+)\S+', '$1<redacted>'
    $t = $t -replace '(?i)("?(access_?token|token|password|secret)"?\s*[:=]\s*"?)[^"\s,}]{8,}', '$1<redacted>'
    return $t
}

function Invoke-External {
    <#
    .SYNOPSIS
        Runs one external process with a hard timeout, redirected streams and no chance to prompt.
    .DESCRIPTION
        The single process seam for Deploy-TaxEditorRelease (prompt §5.4). It never trusts the exit code
        alone: callers read the result back separately. On timeout it kills the whole process tree and
        returns TimedOut = $true; it never throws for a non-zero exit (the caller classifies).
        GH_PROMPT_DISABLED, GIT_TERMINAL_PROMPT and GCM_INTERACTIVE are set in the child's environment
        (prompt §2.6, lesson #411), and stdin is closed so a prompt reads EOF instead of hanging.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Name,
        [string[]]$Arguments = @(),
        [Parameter(Mandatory)][timespan]$Timeout,
        [switch]$Idempotent,
        [string]$WorkingDirectory
    )

    $cmd = Get-Command -Name $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $cmd) {
        return [pscustomobject]@{
            Name = $Name; Arguments = $Arguments; ExitCode = -1; StdOut = ''; StdErr = "executable '$Name' not found on PATH"
            DurationMs = 0; TimedOut = $false; NotFound = $true; Idempotent = [bool]$Idempotent
        }
    }

    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $cmd.Source
    foreach ($a in $Arguments) { $psi.ArgumentList.Add([string]$a) }
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardInput = $true
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    if ($WorkingDirectory) { $psi.WorkingDirectory = $WorkingDirectory }
    $psi.Environment['GH_PROMPT_DISABLED'] = '1'
    $psi.Environment['GH_NO_UPDATE_NOTIFIER'] = '1'
    $psi.Environment['GIT_TERMINAL_PROMPT'] = '0'
    $psi.Environment['GCM_INTERACTIVE'] = 'Never'
    $psi.Environment['NO_COLOR'] = '1'
    $psi.Environment['AZURE_CORE_NO_COLOR'] = 'true'

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $p = [System.Diagnostics.Process]::new()
    $p.StartInfo = $psi
    try {
        $null = $p.Start()
    }
    catch {
        return [pscustomobject]@{
            Name = $Name; Arguments = $Arguments; ExitCode = -1; StdOut = ''; StdErr = "failed to start '$Name': $($_.Exception.Message)"
            DurationMs = $sw.ElapsedMilliseconds; TimedOut = $false; NotFound = $false; Idempotent = [bool]$Idempotent
        }
    }
    try { $p.StandardInput.Close() } catch { Write-Verbose "stdin close for $Name failed: $($_.Exception.Message)" }
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()

    $timedOut = -not $p.WaitForExit([int][math]::Min([int]::MaxValue, $Timeout.TotalMilliseconds))
    if ($timedOut) {
        try { $p.Kill($true) } catch { Write-Verbose "kill of $Name process tree failed: $($_.Exception.Message)" }
        $null = $p.WaitForExit(5000)
    }
    else {
        $p.WaitForExit()   # flushes the async readers
    }
    $sw.Stop()
    $stdout = ''; $stderr = ''
    try { if ($outTask.Wait(5000)) { $stdout = $outTask.Result } } catch { $stdout = '' }
    try { if ($errTask.Wait(5000)) { $stderr = $errTask.Result } } catch { $stderr = '' }
    $exit = if ($timedOut) { -1 } else { $p.ExitCode }
    $p.Dispose()

    [pscustomobject]@{
        Name       = $Name
        Arguments  = $Arguments
        ExitCode   = $exit
        StdOut     = $stdout
        StdErr     = $stderr
        DurationMs = $sw.ElapsedMilliseconds
        TimedOut   = $timedOut
        NotFound   = $false
        Idempotent = [bool]$Idempotent
    }
}

function Invoke-ReleaseHttp {
    <#
    .SYNOPSIS
        The HTTP seam (GHCR registry checks, /health, /readyz). Every call has a timeout and never throws
        for an HTTP status; a network failure returns StatusCode 0 with the error text.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Uri,
        [ValidateSet('GET', 'HEAD')][string]$Method = 'GET',
        [hashtable]$Headers = @{},
        [int]$TimeoutSec = 20
    )
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        # fetch-allowlist: GET/HEAD on our own prod and staging apps (/health, /readyz) and the anonymous GHCR token and manifest endpoints; callers pass only Facts URLs and ghcr.io, never external content (WafFetchGuard, t/3314)
        $resp = Invoke-WebRequest -Uri $Uri -Method $Method -Headers $Headers -TimeoutSec $TimeoutSec `
            -SkipHttpErrorCheck -MaximumRedirection 0 -ErrorAction Stop
        $hdr = @{}
        foreach ($k in $resp.Headers.Keys) { $hdr[$k.ToLowerInvariant()] = (@($resp.Headers[$k]) -join ',') }
        $content = if ($Method -eq 'HEAD') { '' } elseif ($resp.Content -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($resp.Content) } else { [string]$resp.Content }
        [pscustomobject]@{ StatusCode = [int]$resp.StatusCode; Headers = $hdr; Content = $content; Error = ''; DurationMs = $sw.ElapsedMilliseconds }
    }
    catch {
        [pscustomobject]@{ StatusCode = 0; Headers = @{}; Content = ''; Error = $_.Exception.Message; DurationMs = $sw.ElapsedMilliseconds }
    }
}

function Invoke-ReleaseCommand {
    <#
    .SYNOPSIS
        Invoke-External plus the run log: one verbose line per call (redacted), with duration and result.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Ctx,
        [Parameter(Mandatory)][string]$Name,
        [string[]]$Arguments = @(),
        [timespan]$Timeout,
        [switch]$Idempotent,
        [switch]$Mutating,
        [string]$WorkingDirectory
    )
    if (-not $PSBoundParameters.ContainsKey('Timeout')) {
        $Timeout = [timespan]::FromSeconds([double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'commandTimeoutSec' -Default 120))
    }
    if ($Mutating -and $Ctx.WhatIfMode) {
        # Defence in depth for prompt §9 "-WhatIf makes no write calls": a write that reaches here under
        # -WhatIf is a bug in the caller, so refuse it instead of running it.
        throw (New-ReleaseStop -Ctx $Ctx -Class Unknown -Goal 'Keep -WhatIf read-only' `
                -Problem "A mutating call reached the seam under -WhatIf: $Name $(Get-ReleaseRedactedText ($Arguments -join ' '))" `
                -NextSteps @('This is a bug in Deploy-TaxEditorRelease; report it to the PowerShell owner'))
    }
    $r = Invoke-External -Name $Name -Arguments $Arguments -Timeout $Timeout -Idempotent:$Idempotent -WorkingDirectory $WorkingDirectory
    $Ctx.ExternalCallCount++
    $argText = Get-ReleaseRedactedText (($Arguments | ForEach-Object { if ($_ -match '\s') { "'$_'" } else { $_ } }) -join ' ')
    $summary = if ($r.TimedOut) { "TIMED OUT after $([int]$Timeout.TotalSeconds)s (process tree killed)" } else { "exit $($r.ExitCode)" }
    Write-ReleaseLog -Ctx $Ctx -Event 'external' -Detail "$Name $argText -> $summary in $($r.DurationMs)ms" -Quiet:(-not $Mutating -and $r.ExitCode -eq 0)
    if ($r.TimedOut -and -not $r.StdOut -and -not $r.StdErr) {
        # L1: a timeout with no output at all is the shape of a process waiting at a prompt.
        Write-ReleaseLog -Ctx $Ctx -Event 'suspected-prompt' -Detail "$Name produced no output before its timeout: it may be waiting for interactive input (L1)" -Class 'Precondition'
    }
    return $r
}
