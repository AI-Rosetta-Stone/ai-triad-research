<#
.SYNOPSIS
The ONE writer of the three operator-provisioned site-state stores (authorized-users, role-records, proxy-tiers) once they live in
blob storage (PI D-195 option c; t/2428, Security's ruling t/2428#2). No person holds standing write access: this script gives the
signed-in operator a TIME-BOXED, NAMED Storage Blob Data Contributor on ONE container, makes ONE conditional write, verifies it,
and removes the grant with a verified read-back. It builds on Grant-TimedBlobRole.ps1's functions (dot-sourced).

.DESCRIPTION
What it does, in order (each step is a function the tests exercise):
 1. Refuses to start unless the sign-in holds NO assignment of this role at the container scope (Assert-NoStandingGrant): the removal
    deletes by role and scope, so a standing assignment would be destroyed.
 2. Creates the role assignment WITH an ABAC condition that limits read, write and delete of blobs to the `site-state/` prefix.
    The condition is DEFENCE IN DEPTH ONLY (Security): the boundary is the container-wide named grant, and a bad condition cannot widen
    it. The condition is UNTESTED against a live container until the staging rehearsal (t/2428); the rehearsal must show a write
    under site-state/ succeeds AND a write elsewhere is refused before anyone relies on it.
 3. Waits for the grant to be LIVE by a capability probe INSIDE site-state/ (a PUT 201 then DELETE 202 of a throwaway blob), never
    by a list.
 4. Reads the current blob and its ETag in memory over REST; its SHA-256 must equal -ExpectedSha256 (a stale request is refused;
    'ABSENT' means the blob must not exist yet and the write uses If-None-Match: *).
 5. Writes the new content with If-Match on that ETag (never forced), reads it back, and requires the read-back SHA-256 to equal the
    SHA-256 of what was sent.
 6. -Canary: writes the SAME bytes it just read (a new blob version, an unchanged hash) so a store that rarely changes still has a
    logged compared write. The hash must not change.
 7. In a finally: removes the grant and loops until the read-back is KNOWN to be zero (Remove-GrantUntilGone).

WHAT IT PRINTS: environment, store, the SHA-256 before and after, and counts. NEVER content, never an entry, never a path to a
private file. The new content comes from -ContentFile, which must be a private file the operator removes afterwards; it is read in
memory. It must be valid JSON; the store's own parser is NOT run here (that check lives in the server; ServerStorage owns it), so
the operator must run it before this script (open item, t/2428).

RULES ADDED AT SECURITY'S READ (#7803): the body is bytes; -Phase is mandatory and only 'blob-only' runs (the file side is missing
and the file is still the authority); the content file must be under %LOCALAPPDATA%\aitriad\state-change\ (never the repo, a
worktree or C:\tmp), is checked by `node operations/devops/validate-site-state.mjs --store X --file F` (ServerStorage; it must print
only `OK entries=<n>` or `REFUSED <code>`; no validator, no write) and is removed after a verified write. The expected hash is a
CHAIN kept on the ticket: the first write expects ABSENT, each later one the previous run's sha256-after.

IF THE TICKET'S HASH CHAIN AND THE BLOB DISAGREE (the script refuses a stale request, so nothing is written): do NOT edit the chain and do
NOT retry with the blob's current hash to "make it pass". (1) Find out why: a change made outside this script, a failed run whose
read-back was not seen, or a typo in the chain. (2) The previous blob versions are kept 30 days (the site-state/ version rule, t/2427);
the one whose sha256 matches the chain is the last known-good. (3) Restoring a version is a WRITE to production user-content: it needs
the same named grant, a ticket the TL approves, and Security reads the plan first. (4) A new chain entry is posted on the ticket,
saying what happened, once the blob and the chain agree again. A bad authorized-users or role-records write can lock people out, so
the rollback is rehearsed on staging BEFORE any prod write (t/2428, Second Opinion).

WHAT IT DOES NOT DO YET: the FILE side of the dual phase (the same change on the state share). Phase 1 (file only) is the existing
runbook step; the file side is added with the dual phase, once State move 5 (t/2431) defines it. Until then this script writes the
BLOB only, which is the blob-only phase and the staging rehearsal.

Never print the content. Never keep a path in $p near Invoke-Pester (t/2231). Run from a normal terminal, no transcript.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidateSet('prod', 'staging')] [string] $Environment,
    [Parameter(Mandatory)] [ValidateSet('authorized-users', 'role-records', 'proxy-tiers')] [string] $Store,
    [Parameter(Mandatory)] [ValidateSet('blob-only', 'dual', 'file-only')] [string] $Phase,
    [string] $ContentFile = '',
    [Parameter(Mandatory)] [ValidatePattern('^(ABSENT|[0-9a-f]{64})$')] [string] $ExpectedSha256,
    [switch] $Canary,
    [int] $MaxMinutes = 20,
    [int] $ProbeWaitMinutes = 5,
    [string] $Account = 'staitriadkvwl3nywge4iw',
    [string] $ResourceGroup = 'ai-triad'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Reuse the verified-removal and standing-grant functions (the dot-source guard keeps its main block from running).
. (Join-Path $PSScriptRoot 'Grant-TimedBlobRole.ps1') -Container community -Role 'Storage Blob Data Contributor'

# The body is BYTES (Security, #7803): a string body would re-encode a non-UTF-8 existing blob in a canary, and the read-back would then fail.
function Invoke-GrantHttp {
    param([string] $Uri, [string] $Method, [hashtable] $Headers, $Body)
    $args2 = @{ Uri = $Uri; Method = $Method; Headers = $Headers; SkipHttpErrorCheck = $true; TimeoutSec = 45 }   # no default timeout in PowerShell 7: a hung call would hold the grant
    if ($null -ne $Body) { $args2.Body = $Body }
    return Invoke-WebRequest @args2
}

# Phase gate (Security, #7803). The FILE side of the dual phase is not implemented here, and the file is still the authority in
# production, so only the blob-only phase can run, and only it.
function Assert-PhaseAllowed {
    param([string] $PhaseName, [string] $EnvironmentName)
    if ($PhaseName -ne 'blob-only') { throw "phase '$PhaseName' needs the FILE side of the write, which this script does not have yet: refused. Only blob-only runs." }
    if ($EnvironmentName -eq 'prod' -and $PhaseName -ne 'blob-only') { throw 'production runs only the blob-only phase: refused' }
}

# The content file must sit in the operator's private state-change folder: never inside the repo, a worktree or a world-modifiable scratch dir.
function Assert-ContentFileLocation {
    param([string] $FilePath, [string] $AllowedRoot, [string] $RepoRoot)
    $full = [System.IO.Path]::GetFullPath($FilePath)
    $root = [System.IO.Path]::GetFullPath($AllowedRoot).TrimEnd('\') + '\'
    foreach ($bad in @($RepoRoot, 'C:\tmp')) {
        if ($bad -and $full.StartsWith(([System.IO.Path]::GetFullPath($bad).TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase)) { throw "the content file is inside '$bad' (the repo, a worktree or a world-modifiable scratch dir): refused" }
    }
    if (-not $full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { throw "the content file must be under $root (the operator's private state-change folder): refused" }
}

# The store's own parser, run by ServerStorage's validator. It prints only 'OK entries=<n>' or 'REFUSED <code>'. No validator, no write.
function Invoke-StateValidator {
    param([string] $RepoRoot, [string] $StoreName, [string] $FilePath)
    $script = Join-Path $RepoRoot 'operations' 'devops' 'validate-site-state.mjs'
    if (-not (Test-Path -LiteralPath $script)) { throw "the validator $script does not exist (ServerStorage provides it): refused, nothing written" }
    $out = & node $script --store $StoreName --file $FilePath 2>$null
    $line = @($out | Where-Object { $_ })[0]
    if ($LASTEXITCODE -ne 0 -or $line -notmatch '^OK entries=\d+$') { throw "the store validator did not accept the content ($(if ($line -match '^REFUSED [A-Za-z0-9_.:-]{1,40}$') { $line } else { 'no OK line' })): refused, nothing written" }
    return $line
}

$script:AbacCondition ="((!(ActionMatches{'Microsoft.Storage/storageAccounts/blobServices/containers/blobs/read'}) AND !(ActionMatches{'Microsoft.Storage/storageAccounts/blobServices/containers/blobs/write'}) AND !(ActionMatches{'Microsoft.Storage/storageAccounts/blobServices/containers/blobs/delete'}) AND !(ActionMatches{'Microsoft.Storage/storageAccounts/blobServices/containers/blobs/add/action'}) AND !(ActionMatches{'Microsoft.Storage/storageAccounts/blobServices/containers/blobs/move/action'}) AND !(ActionMatches{'Microsoft.Storage/storageAccounts/blobServices/containers/blobs/tags/write'})) OR (@Resource[Microsoft.Storage/storageAccounts/blobServices/containers/blobs:path] StringStartsWith 'site-state/'))"

function Get-StoreContainer([string] $Env) { if ($Env -eq 'prod') { 'user-content' } else { 'staging-user-content' } }

function Get-Sha256Hex([byte[]] $Bytes) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($Bytes)) -replace '-', '').ToLowerInvariant() } finally { $sha.Dispose() }
}

function Get-ResponseBytes($Response) {
    if ($Response.PSObject.Properties['RawContentStream'] -and $Response.RawContentStream) {
        $ms = [System.IO.MemoryStream]::new(); $Response.RawContentStream.Position = 0; $Response.RawContentStream.CopyTo($ms); return $ms.ToArray()
    }
    return [System.Text.Encoding]::UTF8.GetBytes([string]$Response.Content)
}

function Get-EtagHeader($Response) {
    $h = $Response.Headers['ETag']
    if ($h -is [array]) { return [string]$h[0] }
    return [string]$h
}

function Get-EntryCount([byte[]] $Bytes) {
    $obj = [System.Text.Encoding]::UTF8.GetString($Bytes) | ConvertFrom-Json -AsHashtable
    if ($obj -is [System.Collections.IDictionary]) { return $obj.Count }
    if ($obj -is [System.Collections.IEnumerable] -and $obj -isnot [string]) { return @($obj).Count }
    return 1
}

function Get-StorageToken {
    $t = Invoke-GrantAz @('account', 'get-access-token', '--resource', 'https://storage.azure.com/', '--query', 'accessToken', '-o', 'tsv')
    if ($t.ExitCode -ne 0 -or -not $t.Out) { throw 'cannot get a storage token' }
    return [string]$t.Out[0]
}

function Test-StateWriteCapability {
    # PUT 201 then DELETE 202 of a throwaway blob INSIDE site-state/ (so the ABAC condition is exercised too).
    param([string] $AccountName, [string] $ContainerName, [string] $Token)
    $headers = @{ Authorization = "Bearer $Token"; 'x-ms-version' = '2023-11-03' }
    $uri = "https://$AccountName.blob.core.windows.net/$ContainerName/site-state/_writer-probe/$([guid]::NewGuid()).txt"
    try {
        $put = Invoke-GrantHttp -Uri $uri -Method Put -Headers ($headers + @{ 'x-ms-blob-type' = 'BlockBlob' }) -Body 'probe'
        if ([int]$put.StatusCode -ne 201) { return $false }
        $del = Invoke-GrantHttp -Uri $uri -Method Delete -Headers $headers
        return ([int]$del.StatusCode -eq 202)
    }
    catch { return $false }
}

function Wait-StateWriteLive {
    param([string] $AccountName, [string] $ContainerName, [string] $Token, [int] $WaitMinutes, [scriptblock] $Sleep = { param($s) Start-Sleep -Seconds $s })
    $deadline = (Get-Date).AddMinutes($WaitMinutes)
    do {
        if (Test-StateWriteCapability -AccountName $AccountName -ContainerName $ContainerName -Token $Token) { return $true }
        & $Sleep 10
    } while ((Get-Date) -lt $deadline)
    return $false
}

function Invoke-ConditionalStoreWrite {
    # Reads the current blob (hash must equal -Expected), writes -NewBytes with If-Match (or If-None-Match for ABSENT), reads back.
    # Returns [pscustomobject]@{ Before; After; Entries }. Throws, printing nothing of the content, on any mismatch.
    param([string] $BlobUri, [string] $Token, [string] $Expected, [byte[]] $NewBytes, [switch] $Canary)
    $headers = @{ Authorization = "Bearer $Token"; 'x-ms-version' = '2023-11-03' }
    $cur = Invoke-GrantHttp -Uri $BlobUri -Method Get -Headers $headers
    $status = [int]$cur.StatusCode
    $etag = $null; $before = 'ABSENT'; $curBytes = $null
    if ($status -eq 404) {
        if ($Expected -ne 'ABSENT') { throw "the blob does not exist but the request expected sha256 ${Expected}: refused (stale request)" }
        if ($Canary) { throw 'a canary needs an existing blob: refused' }
    }
    elseif ($status -eq 200) {
        $curBytes = Get-ResponseBytes $cur
        $before = Get-Sha256Hex $curBytes
        $etag = Get-EtagHeader $cur
        if ($Expected -eq 'ABSENT') { throw 'the blob already exists but the request expected it absent: refused (stale request)' }
        if ($before -ne $Expected) { throw "the current blob's sha256 is not the one the request named (current $before, expected $Expected): refused, nothing written" }
        if (-not $etag) { throw 'the current blob has no ETag: refused' }
    }
    else { throw "reading the current blob answered status ${status}: refused, nothing written" }

    $send = if ($Canary) { $curBytes } else { $NewBytes }
    $putHeaders = $headers + @{ 'x-ms-blob-type' = 'BlockBlob'; 'x-ms-blob-content-type' = 'application/json' }
    if ($before -eq 'ABSENT') { $putHeaders['If-None-Match'] = '*' } else { $putHeaders['If-Match'] = $etag }
    $put = Invoke-GrantHttp -Uri $BlobUri -Method Put -Headers $putHeaders -Body ([byte[]]$send)
    if ([int]$put.StatusCode -ne 201) { throw "the conditional write answered status $([int]$put.StatusCode) (not 201): nothing is assumed written; read the blob before retrying" }

    $back = Invoke-GrantHttp -Uri $BlobUri -Method Get -Headers $headers
    if ([int]$back.StatusCode -ne 200) { throw "the read-back answered status $([int]$back.StatusCode)" }
    $backBytes = Get-ResponseBytes $back
    $after = Get-Sha256Hex $backBytes
    $sent = Get-Sha256Hex $send
    if ($after -ne $sent) { throw "the read-back sha256 ($after) is not the sha256 of what was sent ($sent): the write is NOT verified" }
    if ($Canary -and $after -ne $before) { throw 'canary: the hash changed; it must not' }
    return [pscustomobject]@{ Before = $before; After = $after; Entries = (Get-EntryCount $backBytes) }
}

if ($MyInvocation.InvocationName -ne '.') {
    Assert-PhaseAllowed -PhaseName $Phase -EnvironmentName $Environment
    $repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..' '..')).Path
    $contentPath = ''
    if (-not $Canary) {
        if (-not $ContentFile -or -not (Test-Path -LiteralPath $ContentFile)) { throw 'give -ContentFile (a private file under the state-change folder; it is read in memory and never printed), or use -Canary' }
        $contentPath = (Resolve-Path -LiteralPath $ContentFile).Path
        Assert-ContentFileLocation -FilePath $contentPath -AllowedRoot (Join-Path $env:LOCALAPPDATA 'aitriad' 'state-change') -RepoRoot $repoRoot
        $newBytes = [System.IO.File]::ReadAllBytes($contentPath)
        $hashBeforeValidator = Get-Sha256Hex $newBytes
        $null = Invoke-StateValidator -RepoRoot $repoRoot -StoreName $Store -FilePath $contentPath
        if ((Get-Sha256Hex ([System.IO.File]::ReadAllBytes($contentPath))) -ne $hashBeforeValidator) { throw "the content file changed while the validator ran: refused, nothing written" }
        if ($newBytes.Length -ge 3 -and $newBytes[0] -eq 0xEF -and $newBytes[1] -eq 0xBB -and $newBytes[2] -eq 0xBF) { throw 'the content file starts with a byte order mark: refused' }
        try { $null = [System.Text.UTF8Encoding]::new($false, $true).GetString($newBytes) | ConvertFrom-Json -AsHashtable } catch { throw 'the content file is not valid UTF-8 JSON: refused, nothing written' }
    }
    else { $newBytes = [byte[]]@() }
    $container = Get-StoreContainer $Environment
    $blobName = "site-state/$Store.json"
    $sub = (Invoke-GrantAz @('account', 'show', '--query', 'id', '-o', 'tsv')).Out[0]
    $me = (Invoke-GrantAz @('ad', 'signed-in-user', 'show', '--query', 'id', '-o', 'tsv')).Out[0]
    if (-not $sub -or -not $me) { throw 'could not resolve the subscription or the signed-in user' }
    $scope = "/subscriptions/$sub/resourceGroups/$ResourceGroup/providers/Microsoft.Storage/storageAccounts/$Account/blobServices/default/containers/$container"
    $role = 'Storage Blob Data Contributor'
    $before = @((Invoke-GrantAz @('role', 'assignment', 'list', '--assignee', $me, '--all', '--query', '[].name', '-o', 'tsv')).Out | Where-Object { $_ }).Count
    $rowsBefore = Get-RowsAtScope -Scope $scope -UserId $me -ContainerName $container -RoleName $role
    Write-Host "BEFORE total roles: $before rows of this role at scope: $rowsBefore"
    Assert-NoStandingGrant -RowsBefore $rowsBefore -RoleName $role -ContainerName $container
    $made = $false
    try {
        $made = $true   # before the create: a create that errors after it exists must still be removed
        $c = Invoke-GrantAz @('role', 'assignment', 'create', '--assignee-object-id', $me, '--assignee-principal-type', 'User', '--role', $role, '--scope', $scope, '--condition', $script:AbacCondition, '--condition-version', '2.0', '-o', 'none')
        if ($c.ExitCode -ne 0) { throw 'grant create returned non-zero' }
        $start = Get-Date
        Write-Host ("GRANTED {0} on container {1} (blob paths limited to site-state/ by condition) {2:HH:mm:ss} cap {3} min" -f $role, $container, $start, $MaxMinutes)
        Write-Host "IF THIS WINDOW DIES, remove it by hand: az role assignment delete --assignee $me --role '$role' --scope $scope"
        $token = Get-StorageToken
        if (-not (Wait-StateWriteLive -AccountName $Account -ContainerName $container -Token $token -WaitMinutes $ProbeWaitMinutes)) { throw "PROBE-TIMEOUT after $ProbeWaitMinutes min: the grant is not live; nothing written" }
        Write-Host ("LIVE (write probe inside site-state/ passed) {0:HH:mm:ss}" -f (Get-Date))
        if (((Get-Date) - $start).TotalMinutes -ge $MaxMinutes) { throw 'the cap passed before the write: nothing written' }
        $r = Invoke-ConditionalStoreWrite -BlobUri "https://$Account.blob.core.windows.net/$container/$blobName" -Token $token -Expected $ExpectedSha256 -NewBytes $newBytes -Canary:$Canary
        Write-Host ("WROTE env={0} store={1} phase={6} canary={2} sha256-before={3} sha256-after={4} entries={5}" -f $Environment, $Store, [bool]$Canary, $r.Before, $r.After, $r.Entries, $Phase)
        # A verified write: the content file is removed (the next request starts from this run's sha256-after, on the ticket).
        if ($contentPath) { Remove-Item -LiteralPath $contentPath -Force; Write-Host 'content file removed' }
    }
    finally {
        if ($made) {
            $null = Remove-GrantUntilGone -Scope $scope -UserId $me -RoleName $role -ContainerName $container
            $after = @((Invoke-GrantAz @('role', 'assignment', 'list', '--assignee', $me, '--all', '--query', '[].name', '-o', 'tsv')).Out | Where-Object { $_ }).Count
            Write-Host ("GRANT REMOVED {0:HH:mm:ss} AFTER total roles: {1}" -f (Get-Date), $after)
        }
    }
}
