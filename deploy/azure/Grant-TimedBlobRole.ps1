<#
.SYNOPSIS
Time-boxed, named role grant on ONE blob container of the prod storage account (PI D-34), with a capability probe before it is
reported live and a removal that is verified, never assumed. Replaces the ad-hoc grantwin.py (t/2244#28, t/2291#58).

.DESCRIPTION
Why this exists (two incidents, 2026-12-16/17):
 * t/2244#28: a tolerated delete failure (network error) left a prod Reader live 1h40 past its cap. REMOVAL is therefore a
   loop: delete, then read the container scope back; it ends only when the read-back is KNOWN to be zero. A failed or unknown
   read-back is "not zero", and the loop keeps trying.
 * t/2291#58: a Contributor was reported live after a LIST (a read) and the runner's first write was refused 7 of 7, because
   RBAC had not propagated. LIVE is therefore reported only after a CAPABILITY PROBE passes: a Reader grant lists the container;
   a Contributor grant writes a tiny probe blob at the CONTAINER ROOT under `_grantwin-probe/` (never under `community/`, the
   prefix every community listing, backfill tool and public list uses) and deletes it (one non-current version stays for the
   account's 30-day soft-delete window; nothing else is touched). The wait is capped at -ProbeWaitMinutes (default 5); on
   timeout it prints PROBE-TIMEOUT and does NOT report live.

Roles: Storage Blob Data Reader, or Storage Blob Data Contributor, on `community` (prod) or `staging-community` (the staging rehearsal
of this script) only for a Contributor (the guard refuses any other container for a write role). The principal is always the signed-in user; the grant is created at the container scope only.
The assignment is set as "made" BEFORE the create, so a create that errors after it exists is still removed. The stop file ends
the window early (the runner's 'done'); the cap ends it otherwise.

STANDING ROLES ARE NEVER TOUCHED (Second Opinion, #7766): `az role assignment delete --assignee --role --scope` removes EVERY matching
assignment, so if the sign-in already holds this role at this scope the create is a no-op and the removal would delete the
standing one. The script therefore REFUSES TO START when the read-back for this role at this scope is not known to be zero.

WHAT THE WINDOW DEPENDS ON: the `finally` covers a normal exit, an error and Ctrl+C. It does NOT cover a closed terminal, a killed
shell or a power loss (the shape of t/2244#28), so GRANTED prints the exact removal command to run by hand. The removal loop has no
attempt limit by design: an EXPIRED az login makes it spin until someone signs in again; the person who ran the script (DeployAzure)
watches it and checks the role list at the cap time.

Never keep a path in $p in a script that calls Invoke-Pester (t/2231). No blob is read or written except the Contributor probe.
Run from a normal terminal, no transcript.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Container,
    [Parameter(Mandatory)] [ValidateSet('Storage Blob Data Reader', 'Storage Blob Data Contributor')] [string] $Role,
    [int] $MaxMinutes = 60,
    [string] $StopFile = '',
    [int] $ProbeWaitMinutes = 5,
    [string] $Account = 'staitriadkvwl3nywge4iw',
    [string] $ResourceGroup = 'ai-triad'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# The only seam the tests replace: one az call, returning ExitCode and the stdout lines.
function Invoke-GrantAz {
    param([string[]] $AzArgs)
    $out = & az @AzArgs --only-show-errors 2>$null
    return [pscustomobject]@{ ExitCode = $LASTEXITCODE; Out = @($out) }
}

# The second seam: the probe's one HTTP call, so the tests can exercise the status rule (PUT must answer 201, DELETE 202).
function Invoke-GrantHttp {
    param([string] $Uri, [string] $Method, [hashtable] $Headers, [string] $Body)
    $args2 = @{ Uri = $Uri; Method = $Method; Headers = $Headers; SkipHttpErrorCheck = $true }
    if ($Body) { $args2.Body = $Body }
    return Invoke-WebRequest @args2
}

function Get-RowsAtScope {
    # Returns the number of assignments of THIS ROLE for the signed-in user AT the container scope, or $null when it cannot be read.
    # Counting by role matters: the sign-in holds a standing Reader on some staging containers (D-34), which must not keep the
    # removal loop spinning (found in the first staging rehearsal, 2026-12-17).
    param([string] $Scope, [string] $UserId, [string] $ContainerName, [string] $RoleName)
    $r = Invoke-GrantAz @('role', 'assignment', 'list', '--assignee', $UserId, '--scope', $Scope, '--query', '[].[roleDefinitionName,scope]', '-o', 'tsv')
    if ($r.ExitCode -ne 0) { return $null }
    return @($r.Out | Where-Object { $_ -and $_ -like "$RoleName*/containers/$ContainerName" }).Count
}

function Assert-NoStandingGrant {
    # Refuse to start unless the count of THIS role at THIS scope is known to be zero (a standing assignment would be deleted later).
    param($RowsBefore, [string] $RoleName, [string] $ContainerName)
    if ($null -eq $RowsBefore) { throw "cannot read the current assignments of '$RoleName' at container '$ContainerName': refusing to start" }
    if ($RowsBefore -ne 0) { throw "the sign-in already holds '$RoleName' at container '$ContainerName' ($RowsBefore): a standing assignment, which the removal would delete; refusing to start" }
}

function Remove-GrantUntilGone {
    # Delete, then verify. Unknown read-back counts as NOT gone. Returns the attempts made.
    param([string] $Scope, [string] $UserId, [string] $RoleName, [string] $ContainerName, [scriptblock] $Sleep = { param($s) Start-Sleep -Seconds $s }, [int] $MaxAttempts = 0)
    $attempt = 0
    while ($true) {
        $attempt++
        $null = Invoke-GrantAz @('role', 'assignment', 'delete', '--assignee', $UserId, '--role', $RoleName, '--scope', $Scope)
        $n = Get-RowsAtScope -Scope $Scope -UserId $UserId -ContainerName $ContainerName -RoleName $RoleName
        Write-Host ("REMOVE attempt {0} {1:HH:mm:ss} rows at scope: {2}" -f $attempt, (Get-Date), $(if ($null -eq $n) { 'unknown' } else { $n }))
        if ($n -eq 0) { return $attempt }
        if ($MaxAttempts -gt 0 -and $attempt -ge $MaxAttempts) { throw "grant still present or unreadable after $attempt attempts" }
        & $Sleep ([Math]::Min(60, 5 * $attempt))
    }
}

function Test-GrantCapability {
    # One probe attempt. Reader: list one blob. Contributor: PUT then DELETE a probe blob in memory over REST.
    param([string] $RoleName, [string] $AccountName, [string] $ContainerName)
    if ($RoleName -eq 'Storage Blob Data Reader') {
        $r = Invoke-GrantAz @('storage', 'blob', 'list', '--account-name', $AccountName, '--container-name', $ContainerName, '--auth-mode', 'login', '--num-results', '1', '--query', '[].name', '-o', 'none')
        return ($r.ExitCode -eq 0)
    }
    $t = Invoke-GrantAz @('account', 'get-access-token', '--resource', 'https://storage.azure.com/', '--query', 'accessToken', '-o', 'tsv')
    if ($t.ExitCode -ne 0 -or -not $t.Out) { return $false }
    $headers = @{ Authorization = "Bearer $($t.Out[0])"; 'x-ms-version' = '2023-11-03' }
    $uri = "https://$AccountName.blob.core.windows.net/$ContainerName/_grantwin-probe/$([guid]::NewGuid()).txt"
    try {
        $put = Invoke-GrantHttp -Uri $uri -Method Put -Headers ($headers + @{ 'x-ms-blob-type' = 'BlockBlob' }) -Body 'probe'
        if ([int]$put.StatusCode -ne 201) { return $false }
        $del = Invoke-GrantHttp -Uri $uri -Method Delete -Headers $headers
        return ([int]$del.StatusCode -eq 202)
    }
    catch { return $false }
}

function Wait-GrantLive {
    # Retries the probe every 10 s up to $WaitMinutes. Returns $true only when a probe passed.
    param([string] $RoleName, [string] $AccountName, [string] $ContainerName, [int] $WaitMinutes, [scriptblock] $Sleep = { param($s) Start-Sleep -Seconds $s })
    $deadline = (Get-Date).AddMinutes($WaitMinutes)
    do {
        if (Test-GrantCapability -RoleName $RoleName -AccountName $AccountName -ContainerName $ContainerName) { return $true }
        & $Sleep 10
    } while ((Get-Date) -lt $deadline)
    return $false
}

if ($MyInvocation.InvocationName -ne '.') {
    if ($Role -eq 'Storage Blob Data Contributor' -and $Container -notin @('community', 'staging-community')) { throw 'a write grant is allowed on community (prod) or staging-community (the staging rehearsal) only' }
    if ($Container -match '[^a-z0-9-]') { throw 'container name is not a plain container name' }
    $sub = (Invoke-GrantAz @('account', 'show', '--query', 'id', '-o', 'tsv')).Out[0]
    $me = (Invoke-GrantAz @('ad', 'signed-in-user', 'show', '--query', 'id', '-o', 'tsv')).Out[0]
    if (-not $sub -or -not $me) { throw 'could not resolve the subscription or the signed-in user' }
    $scope = "/subscriptions/$sub/resourceGroups/$ResourceGroup/providers/Microsoft.Storage/storageAccounts/$Account/blobServices/default/containers/$Container"
    if ($StopFile -and (Test-Path -LiteralPath $StopFile)) { Remove-Item -LiteralPath $StopFile -Force }
    $before = @((Invoke-GrantAz @('role', 'assignment', 'list', '--assignee', $me, '--all', '--query', '[].name', '-o', 'tsv')).Out | Where-Object { $_ }).Count
    $rowsBefore = Get-RowsAtScope -Scope $scope -UserId $me -ContainerName $Container -RoleName $Role
    Write-Host "BEFORE total roles: $before rows of this role at scope: $rowsBefore"
    Assert-NoStandingGrant -RowsBefore $rowsBefore -RoleName $Role -ContainerName $Container
    $made = $false
    try {
        $made = $true   # before the create: a create that errors after it exists must still be removed
        $c = Invoke-GrantAz @('role', 'assignment', 'create', '--assignee-object-id', $me, '--assignee-principal-type', 'User', '--role', $Role, '--scope', $scope, '-o', 'none')
        if ($c.ExitCode -ne 0) { throw 'grant create returned non-zero' }
        $start = Get-Date
        Write-Host ("GRANTED {0} on container {1} {2:HH:mm:ss} cap {3} min" -f $Role, $Container, $start, $MaxMinutes)
        Write-Host "IF THIS WINDOW DIES (closed terminal, killed shell), remove it by hand: az role assignment delete --assignee $me --role '$Role' --scope $scope"
        if (Wait-GrantLive -RoleName $Role -AccountName $Account -ContainerName $Container -WaitMinutes $ProbeWaitMinutes) {
            Write-Host ("LIVE (capability probe passed) {0:HH:mm:ss}" -f (Get-Date))
        }
        else {
            Write-Host ("PROBE-TIMEOUT after {0} min: NOT reported live; the grant stays until the stop file or the cap" -f $ProbeWaitMinutes)
        }
        while (((Get-Date) - $start).TotalMinutes -lt $MaxMinutes) {
            if ($StopFile -and (Test-Path -LiteralPath $StopFile)) { Write-Host ("stop file seen {0:HH:mm:ss}" -f (Get-Date)); break }
            Start-Sleep -Seconds 10
        }
    }
    finally {
        if ($made) {
            $null = Remove-GrantUntilGone -Scope $scope -UserId $me -RoleName $Role -ContainerName $Container
            $after = @((Invoke-GrantAz @('role', 'assignment', 'list', '--assignee', $me, '--all', '--query', '[].name', '-o', 'tsv')).Out | Where-Object { $_ }).Count
            Write-Host ("GRANT REMOVED {0:HH:mm:ss} AFTER total roles: {1}" -f (Get-Date), $after)
        }
    }
}
